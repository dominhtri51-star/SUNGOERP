import UIKit
import WebKit
import Capacitor
import LocalAuthentication
import Security
import AVFoundation
import QuickLook
import Speech

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let windowScene = scene as? UIWindowScene else { return }

        if window == nil {
            window = UIWindow(windowScene: windowScene)
        }
        if !(window?.rootViewController is SungoBridgeViewController) {
            window?.rootViewController = SungoBridgeViewController()
        }
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)

        if let shortcut = connectionOptions.shortcutItem {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in
                (self?.window?.rootViewController as? SungoBridgeViewController)?.handleShortcutAction(shortcut.type)
            }
        }
    }

    func windowScene(
        _ windowScene: UIWindowScene,
        performActionFor shortcutItem: UIApplicationShortcutItem,
        completionHandler: @escaping (Bool) -> Void
    ) {
        if let vc = window?.rootViewController as? SungoBridgeViewController {
            vc.handleShortcutAction(shortcutItem.type)
            completionHandler(true)
        } else {
            completionHandler(false)
        }
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

// MARK: - WKUIDelegate Proxy (Preserves Capacitor Sync Bridge + Grants Trusted Sungo Media Capture)
final class SungoWebUIDelegateProxy: NSObject, WKUIDelegate {
    private weak var baseDelegate: WKUIDelegate?

    init(baseDelegate: WKUIDelegate?) {
        self.baseDelegate = baseDelegate
        super.init()
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        if let base = baseDelegate,
           base.responds(to: #selector(WKUIDelegate.webView(_:runJavaScriptAlertPanelWithMessage:initiatedByFrame:completionHandler:))) {
            base.webView?(webView, runJavaScriptAlertPanelWithMessage: message, initiatedByFrame: frame, completionHandler: completionHandler)
        } else {
            completionHandler()
        }
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        if let base = baseDelegate,
           base.responds(to: #selector(WKUIDelegate.webView(_:runJavaScriptConfirmPanelWithMessage:initiatedByFrame:completionHandler:))) {
            base.webView?(webView, runJavaScriptConfirmPanelWithMessage: message, initiatedByFrame: frame, completionHandler: completionHandler)
        } else {
            completionHandler(false)
        }
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        if let base = baseDelegate,
           base.responds(to: #selector(WKUIDelegate.webView(_:runJavaScriptTextInputPanelWithPrompt:defaultText:initiatedByFrame:completionHandler:))) {
            base.webView?(webView, runJavaScriptTextInputPanelWithPrompt: prompt, defaultText: defaultText, initiatedByFrame: frame, completionHandler: completionHandler)
        } else {
            completionHandler(nil)
        }
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let base = baseDelegate,
           base.responds(to: #selector(WKUIDelegate.webView(_:createWebViewWith:for:windowFeatures:))) {
            return base.webView?(webView, createWebViewWith: configuration, for: navigationAction, windowFeatures: windowFeatures)
        }
        if let url = navigationAction.request.url {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
        }
        return nil
    }

    func webView(
        _ webView: WKWebView,
        requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo,
        type: WKMediaCaptureType,
        decisionHandler: @escaping (WKPermissionDecision) -> Void
    ) {
        let host = origin.host.lowercased()
        let proto = origin.protocol.lowercased()
        let isTrustedSungo = (
            proto == "https" &&
            (host == "sungo.vn" || host.hasSuffix(".sungo.vn")) &&
            !host.hasPrefix("shop.") &&
            !host.hasPrefix("store.")
        )
        let isLocalShell = (proto == "capacitor" && host == "localhost")
        if isTrustedSungo || isLocalShell {
            decisionHandler(.grant)
        } else {
            decisionHandler(.prompt)
        }
    }
}

// MARK: - Custom Capacitor Bridge ViewController (Injects Native Capabilities & WebView Shims)
@objc(SungoBridgeViewController)
class SungoBridgeViewController: CAPBridgeViewController {

    private static let sessionScriptMarker = "/*SUNGO_SESSION_BOOTSTRAP*/"
    private var uiDelegateProxy: SungoWebUIDelegateProxy?
    private var pendingModuleHash: String?
    private var pendingNotificationPath: String?
    private var glassDock: SungoLiquidGlassDock?
    private var urlObservation: NSKeyValueObservation?

    override open func capacitorDidLoad() {
        super.capacitorDidLoad()

        statusBarStyle = .lightContent
        let darkBg = UIColor(red: 9.0 / 255.0, green: 14.0 / 255.0, blue: 26.0 / 255.0, alpha: 1.0)
        view.backgroundColor = darkBg
        webView?.backgroundColor = darkBg
        webView?.scrollView.backgroundColor = darkBg
        webView?.allowsBackForwardNavigationGestures = true

        if let currentUIDelegate = webView?.uiDelegate {
            let proxy = SungoWebUIDelegateProxy(baseDelegate: currentUIDelegate)
            self.uiDelegateProxy = proxy
            webView?.uiDelegate = proxy
        }

        bridge?.registerPluginInstance(SungoNativePlugin())
        installGlobalNativeShims()
        installLiquidGlassDock()
    }

    private func installLiquidGlassDock() {
        let dock = SungoLiquidGlassDock()
        dock.translatesAutoresizingMaskIntoConstraints = false
        dock.isHidden = true
        dock.onQuickScan = { [weak self] in
            self?.webView?.evaluateJavaScript(
                "if (window.SungoIOS && window.SungoIOS.triggerQuickScan) { window.SungoIOS.triggerQuickScan(); }",
                completionHandler: nil
            )
        }
        dock.onQuickPrint = { [weak self] in
            self?.webView?.evaluateJavaScript("window.print();", completionHandler: nil)
        }
        view.addSubview(dock)

        let topConstraint = dock.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 132)
        dock.verticalOffsetConstraint = topConstraint
        NSLayoutConstraint.activate([
            dock.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -8),
            topConstraint
        ])
        self.glassDock = dock

        urlObservation = webView?.observe(\.url, options: [.new]) { [weak self] wv, _ in
            DispatchQueue.main.async {
                let host = wv.url?.host?.lowercased() ?? ""
                let path = wv.url?.path.lowercased() ?? ""
                let onErpDashboard = host == "app.sungo.vn" && path.contains("dashboard")
                self?.glassDock?.setDockVisible(onErpDashboard)
            }
        }
    }

    func handleShortcutAction(_ actionType: String) {
        switch actionType {
        case "vn.sungo.erp.action.scan":
            // Chỉ cho phép quét mã sau khi đã đăng nhập vào hệ thống nội bộ app.sungo.vn
            if let host = webView?.url?.host?.lowercased(),
               host == "app.sungo.vn",
               let path = webView?.url?.path.lowercased(),
               path.contains("dashboard") {
                webView?.evaluateJavaScript(
                    "if (window.SungoIOS && window.SungoIOS.triggerQuickScan) { window.SungoIOS.triggerQuickScan(); }",
                    completionHandler: nil
                )
            }
        case "vn.sungo.erp.action.checkin":
            navigateOrStageModule(hash: "#my-hub")
        case "vn.sungo.erp.action.pos":
            navigateOrStageModule(hash: "#branch-pos")
        default:
            break
        }
    }

    private func navigateOrStageModule(hash: String) {
        if let currentURL = webView?.url,
           let host = currentURL.host?.lowercased(),
           host == "app.sungo.vn",
           currentURL.path.contains("dashboard") {
            if let dest = URL(string: "https://app.sungo.vn/dashboard.html\(hash)") {
                webView?.load(URLRequest(url: dest))
            }
            return
        }
        if let active = SungoSessionStore.shared.load() {
            stageSessionAndLoad(
                origin: "https://app.sungo.vn",
                token: active.token,
                sessionJson: active.sessionJson,
                companyCode: active.effectiveCompany,
                targetHash: hash
            )
        } else {
            pendingModuleHash = hash
        }
    }

    func queueNotificationOpen(path: String) {
        let safePath = path.hasPrefix("/") ? path : "/\(path)"
        if let currentHost = webView?.url?.host?.lowercased(), currentHost == "app.sungo.vn",
           let dest = URL(string: "https://app.sungo.vn\(safePath)") {
            webView?.load(URLRequest(url: dest))
            return
        }
        pendingNotificationPath = safePath
        if let active = SungoSessionStore.shared.load() {
            stageSessionAndLoad(
                origin: active.origin,
                token: active.token,
                sessionJson: active.sessionJson,
                companyCode: active.effectiveCompany
            )
        }
    }

    func stageSessionAndLoad(origin: String, token: String, sessionJson: String, companyCode: String = "HQ", targetHash: String? = nil) {
        guard let uc = webView?.configuration.userContentController else { return }

        let cleanCompany = companyCode.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        let resolvedCompany = cleanCompany.isEmpty ? "HQ" : cleanCompany
        SungoSessionStore.shared.save(.init(origin: origin, token: token, sessionJson: sessionJson, companyCode: resolvedCompany))

        let kept = uc.userScripts.filter { !$0.source.contains(Self.sessionScriptMarker) }
        uc.removeAllUserScripts()
        for s in kept {
            uc.addUserScript(s)
        }

        let originLiteral = Self.jsStringLiteral(origin)
        let tokenLiteral = Self.jsStringLiteral(token)
        let sessionLiteral = Self.jsStringLiteral(sessionJson)
        let companyLiteral = Self.jsStringLiteral(resolvedCompany)

        let scriptSource = """
        \(Self.sessionScriptMarker)
        (function() {
          try {
            var p = window.location.pathname || '';
            if (window.location.origin === \(originLiteral) && p !== '/' && p !== '/index.html') {
              if (!localStorage.getItem('sungo_token')) {
                localStorage.setItem('sungo_token', \(tokenLiteral));
                localStorage.setItem('sungo_user', \(sessionLiteral));
                localStorage.setItem('user', \(sessionLiteral));
                localStorage.setItem('sungo_active_company', \(companyLiteral));
                document.cookie = 'sungo_company=' + encodeURIComponent(\(companyLiteral)) + '; path=/; SameSite=Lax; max-age=2592000';
              }
            }
          } catch (e) {}
        })();
        """
        let bootstrap = WKUserScript(
            source: scriptSource,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        uc.addUserScript(bootstrap)

        SungoPushManager.shared.setActiveSession(origin: origin, jwt: token)

        let queuedNotifPath = pendingNotificationPath
        pendingNotificationPath = nil
        let resolvedHash = targetHash ?? pendingModuleHash ?? ""
        pendingModuleHash = nil
        let finalTarget = queuedNotifPath != nil ? "\(origin)\(queuedNotifPath!)" : "\(origin)/dashboard.html\(resolvedHash)"
        if let targetURL = URL(string: finalTarget) {
            webView?.load(URLRequest(url: targetURL))
        }
    }

    func clearSessionAndReturnToShell() {
        glassDock?.setDockVisible(false)
        SungoSessionStore.shared.delete()
        if let uc = webView?.configuration.userContentController {
            let kept = uc.userScripts.filter { !$0.source.contains(Self.sessionScriptMarker) }
            uc.removeAllUserScripts()
            for s in kept {
                uc.addUserScript(s)
            }
        }
        SungoPushManager.shared.clearActiveSession()
        if let localBase = bridge?.config.localURL,
           let shellURL = URL(string: "\(localBase.absoluteString)/index.html?logged_out=1") {
            webView?.load(URLRequest(url: shellURL))
        }
    }

    private func installGlobalNativeShims() {
        guard let uc = webView?.configuration.userContentController else { return }

        // 1. Early Document-Start Shim: Mark Native iOS Platform & Intercept Remote Logout -> Native Shell
        let startJS = """
        (function() {
          window.__SUNGO_IOS_NATIVE__ = true;
          try {
            var host = (window.location.hostname || '').toLowerCase();
            var path = window.location.pathname || '';
            if (host.endsWith('sungo.vn') && (path === '/index.html' || path === '/')) {
              localStorage.removeItem('sungo_token');
              localStorage.removeItem('sungo_user');
              localStorage.removeItem('user');
              window.addEventListener('DOMContentLoaded', function() {
                if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.SungoNative) {
                  window.Capacitor.Plugins.SungoNative.returnToShell();
                }
              });
            }
          } catch (e) {}
        })();
        """
        uc.addUserScript(WKUserScript(source: startJS, injectionTime: .atDocumentStart, forMainFrameOnly: true))

        // 2. Document-End Shim: AirPrint, Native QuickLook PDF/Blob Preview, Excel Share Sheet, Speech & QR Helper
        let endJS = """
        (function() {
          if (window.__sungoIosShimsInstalled) return;
          window.__sungoIosShimsInstalled = true;

          function getPlugin() {
            return window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.SungoNative
              ? window.Capacitor.Plugins.SungoNative
              : null;
          }

          function extFromMime(mime) {
            var m = String(mime || '').toLowerCase();
            if (m.indexOf('pdf') > -1) return '.pdf';
            if (m.indexOf('png') > -1) return '.png';
            if (m.indexOf('jpeg') > -1 || m.indexOf('jpg') > -1) return '.jpg';
            if (m.indexOf('spreadsheet') > -1 || m.indexOf('excel') > -1) return '.xlsx';
            if (m.indexOf('csv') > -1) return '.csv';
            if (m.indexOf('html') > -1) return '.html';
            return '.pdf';
          }

          function openBlobOrDataInQuickLook(targetUrl, suggestedName) {
            var p = getPlugin();
            if (!p || (!p.previewBase64File && !p.shareBase64File)) return false;
            var deliver = function(b64, mime) {
              var ext = extFromMime(mime);
              var fname = suggestedName || ('SUNGO_ChungTu_' + Date.now() + ext);
              if (fname.indexOf('.') === -1) fname += ext;
              var payload = { filename: fname, base64: b64, mimeType: mime || 'application/pdf' };
              if (p.previewBase64File) {
                p.previewBase64File(payload);
              } else {
                p.shareBase64File(payload);
              }
            };

            if (targetUrl.indexOf('data:') === 0) {
              var commaIdx = targetUrl.indexOf(',');
              if (commaIdx > -1) {
                var header = targetUrl.slice(5, commaIdx);
                var mime = header.split(';')[0] || 'application/pdf';
                deliver(targetUrl.slice(commaIdx + 1), mime);
                return true;
              }
            } else if (targetUrl.indexOf('blob:') === 0) {
              fetch(targetUrl).then(function(r) { return r.blob(); }).then(function(blob) {
                var reader = new FileReader();
                reader.onloadend = function() {
                  var res = String(reader.result || '');
                  var idx = res.indexOf(',');
                  if (idx > -1) {
                    deliver(res.slice(idx + 1), blob.type || 'application/pdf');
                  }
                };
                reader.readAsDataURL(blob);
              }).catch(function() {});
              return true;
            }
            return false;
          }

          // Hide PWA install banners & inject subtle Apple Liquid Glass translucency polish on iOS
          var style = document.createElement('style');
          style.textContent = [
            '#pwa-install-banner, #sidebar-install-pwa-btn, .pwa-install-trigger { display: none !important; }',
            'header.sticky, #mobile-bottom-nav { -webkit-backdrop-filter: blur(24px) saturate(185%) !important; backdrop-filter: blur(24px) saturate(185%) !important; }'
          ].join('\\n');
          (document.head || document.documentElement).appendChild(style);

          // Native AirPrint override for window.print()
          window.print = function() {
            var p = getPlugin();
            if (p && p.printCurrentPage) {
              p.printCurrentPage({ jobName: document.title || 'SUNGO ERP' });
            }
          };

          // Virtual Print Window & Blob/Data QuickLook shim for window.open(...)
          var origOpen = window.open;
          window.open = function(url, target, features) {
            var cleanUrl = String(url || '').trim();
            if (!cleanUrl || cleanUrl === 'about:blank') {
              var buffer = '';
              var flushed = false;
              function flushPrint() {
                if (flushed || !buffer.trim()) return;
                flushed = true;
                var p = getPlugin();
                if (p && p.previewAndPrintHtml) {
                  p.previewAndPrintHtml({
                    html: buffer,
                    baseUrl: window.location.origin,
                    jobName: document.title || 'Chứng từ SUNGO ERP'
                  });
                }
              }
              var fakeDoc = {
                open: function() { buffer = ''; return fakeDoc; },
                write: function(html) {
                  buffer += String(html || '');
                  clearTimeout(fakeDoc._t);
                  fakeDoc._t = setTimeout(flushPrint, 250);
                },
                writeln: function(html) {
                  fakeDoc.write(String(html || '') + '\\n');
                },
                close: function() {
                  clearTimeout(fakeDoc._t);
                  setTimeout(flushPrint, 80);
                },
                body: { innerHTML: '' }
              };
              return {
                document: fakeDoc,
                focus: function() {},
                print: function() { flushPrint(); },
                close: function() {},
                closed: false
              };
            }

            if (cleanUrl.indexOf('blob:') === 0 || cleanUrl.indexOf('data:') === 0) {
              if (openBlobOrDataInQuickLook(cleanUrl)) {
                return {
                  focus: function() {},
                  print: function() {},
                  close: function() {},
                  closed: false
                };
              }
            }

            return origOpen ? origOpen.call(window, url, target, features) : null;
          };

          // Patch SheetJS XLSX.writeFile to open Native iOS Share Sheet (Save to Files / Zalo / Mail)
          function patchXlsx() {
            if (window.XLSX && !window.XLSX.__sungoPatched && typeof window.XLSX.write === 'function') {
              var origWriteFile = window.XLSX.writeFile;
              window.XLSX.writeFile = function(wb, filename, opts) {
                var p = getPlugin();
                if (p && p.shareBase64File) {
                  try {
                    var bookType = (opts && opts.bookType) || 'xlsx';
                    var b64 = window.XLSX.write(wb, Object.assign({}, opts || {}, { bookType: bookType, type: 'base64' }));
                    p.shareBase64File({
                      filename: filename || ('SUNGO_Export.' + bookType),
                      base64: b64,
                      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                    });
                    return;
                  } catch (e) {}
                }
                return origWriteFile.apply(window.XLSX, arguments);
              };
              window.XLSX.__sungoPatched = true;
            }
          }
          patchXlsx();
          setTimeout(patchXlsx, 1500);

          // Intercept <a download> & <a href="blob:...|data:..."> clicks for Native iOS QuickLook / Share Sheet
          document.addEventListener('click', function(ev) {
            var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
            if (!a) return;
            var href = a.getAttribute('href') || '';
            if (href.indexOf('blob:') !== 0 && href.indexOf('data:') !== 0) return;

            var hasDownload = a.hasAttribute('download');
            var fname = a.getAttribute('download') || '';
            var p = getPlugin();
            if (!p) return;

            if (!hasDownload && p.previewBase64File) {
              if (openBlobOrDataInQuickLook(href, fname || undefined)) {
                ev.preventDefault();
                return;
              }
            }

            if (p.shareBase64File) {
              var exportName = fname || ('SUNGO_Document_' + Date.now());
              if (href.indexOf('data:') === 0) {
                ev.preventDefault();
                var parts = href.split(',');
                if (parts.length > 1) {
                  p.shareBase64File({ filename: exportName, base64: parts[1], mimeType: 'application/octet-stream' });
                }
              } else if (href.indexOf('blob:') === 0) {
                ev.preventDefault();
                fetch(href).then(function(r) { return r.blob(); }).then(function(blob) {
                  var reader = new FileReader();
                  reader.onloadend = function() {
                    var res = String(reader.result || '');
                    var idx = res.indexOf(',');
                    if (idx > -1) {
                      var finalName = exportName.indexOf('.') > -1 ? exportName : (exportName + extFromMime(blob.type));
                      p.shareBase64File({
                        filename: finalName,
                        base64: res.slice(idx + 1),
                        mimeType: blob.type || 'application/octet-stream'
                      });
                    }
                  };
                  reader.readAsDataURL(blob);
                }).catch(function() {});
              }
            }
          }, true);

          // Expose global helper for ERP modules (native barcode scanner, speech recognition, CallKit VoIP, shell return & haptics)
          window.SungoIOS = {
            isNative: true,
            supportsNativeVoIP: true,
            startNativeCall: function(opts) {
              var p = getPlugin();
              return p && p.startNativeCall ? p.startNativeCall(opts || {}) : Promise.reject(new Error('Unavailable'));
            },
            endNativeCall: function() {
              var p = getPlugin();
              return p && p.endNativeCall ? p.endNativeCall() : Promise.resolve();
            },
            setNativeCallMuted: function(muted) {
              var p = getPlugin();
              return p && p.setNativeCallMuted ? p.setNativeCallMuted({ muted: !!muted }) : Promise.resolve();
            },
            setNativeCallSpeaker: function(enabled) {
              var p = getPlugin();
              return p && p.setNativeCallSpeaker ? p.setNativeCallSpeaker({ enabled: !!enabled }) : Promise.resolve();
            },
            getNativeCallState: function() {
              var p = getPlugin();
              return p && p.getNativeCallState ? p.getNativeCallState() : Promise.resolve({ active: false });
            },
            scanBarcode: function() {
              var p = getPlugin();
              return p && p.scanBarcode ? p.scanBarcode() : Promise.reject(new Error('Unavailable'));
            },
            recognizeSpeech: function() {
              var p = getPlugin();
              return p && p.recognizeSpeech ? p.recognizeSpeech() : Promise.reject(new Error('Unavailable'));
            },
            stopSpeech: function() {
              var p = getPlugin();
              return p && p.stopSpeech ? p.stopSpeech() : Promise.resolve();
            },
            returnToShell: function() {
              var p = getPlugin();
              if (p && p.returnToShell) return p.returnToShell();
              window.location.href = '/index.html';
            },
            hapticSuccess: function() {
              var p = getPlugin();
              if (p && p.haptic) p.haptic({ style: 'success' });
            },
            triggerQuickScan: function() {
              window.SungoIOS.scanBarcode().then(function(res) {
                if (!res || !res.code) return;
                window.SungoIOS.hapticSuccess();
                var activeEl = document.activeElement;
                if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA') && !activeEl.readOnly && !activeEl.disabled) {
                  activeEl.value = res.code;
                  activeEl.dispatchEvent(new Event('input', { bubbles: true }));
                  activeEl.dispatchEvent(new Event('change', { bubbles: true }));
                  return;
                }
                if (navigator.clipboard && navigator.clipboard.writeText) {
                  navigator.clipboard.writeText(res.code).catch(function() {});
                }
                alert('Đã quét & sao chép mã: ' + res.code);
              }).catch(function() {});
            }
          };
        })();
        """
        uc.addUserScript(WKUserScript(source: endJS, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
    }

    private static func jsStringLiteral(_ value: String) -> String {
        if let data = try? JSONEncoder().encode(value),
           let encoded = String(data: data, encoding: .utf8) {
            return encoded
        }
        return "\"\""
    }
}

// MARK: - Secure Keychain Credentials & Active Session Stores
final class SungoKeychainStore {
    static let shared = SungoKeychainStore()
    private let service = "vn.sungo.erp.biometric.auth"
    private let account = "primary_staff_account"

    struct SavedCredentials: Codable {
        let origin: String
        let username: String
        let password: String
    }

    func save(_ creds: SavedCredentials) {
        guard let data = try? JSONEncoder().encode(creds) else { return }
        delete()
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            kSecValueData as String: data
        ]
        SecItemAdd(query as CFDictionary, nil)
    }

    func load() -> SavedCredentials? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess,
              let data = item as? Data,
              let creds = try? JSONDecoder().decode(SavedCredentials.self, from: data) else {
            return nil
        }
        return creds
    }

    func delete() {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        SecItemDelete(query as CFDictionary)
    }
}

final class SungoSessionStore {
    static let shared = SungoSessionStore()
    private let service = "vn.sungo.erp.active.session"
    private let account = "current_jwt_session"

    struct ActiveSession: Codable {
        let origin: String
        let token: String
        let sessionJson: String
        let companyCode: String?

        var effectiveCompany: String {
            let c = (companyCode ?? "HQ").trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
            return c.isEmpty ? "HQ" : c
        }
    }

    func save(_ session: ActiveSession) {
        guard let data = try? JSONEncoder().encode(session) else { return }
        delete()
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String: data
        ]
        SecItemAdd(query as CFDictionary, nil)
    }

    func load() -> ActiveSession? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess,
              let data = item as? Data,
              let session = try? JSONDecoder().decode(ActiveSession.self, from: data) else {
            return nil
        }
        return session
    }

    func delete() {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        SecItemDelete(query as CFDictionary)
    }
}

// MARK: - Native QuickLook PDF / Document Viewer (Supports Zoom, Markup, AirPrint & Share)
final class SungoQuickLookController: QLPreviewController, QLPreviewControllerDataSource {
    private let previewItemURL: NSURL

    init(fileURL: URL) {
        self.previewItemURL = fileURL as NSURL
        super.init(nibName: nil, bundle: nil)
        self.dataSource = self
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func numberOfPreviewItems(in controller: QLPreviewController) -> Int {
        return 1
    }

    func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
        return previewItemURL
    }
}

// MARK: - Native Print Preview Modal (Supports Tailwind / Images / Signatures / AirPrint)
final class SungoPrintPreviewController: UIViewController, WKNavigationDelegate {
    private let htmlContent: String
    private let baseURL: URL?
    private let printJobName: String
    private var previewWebView: WKWebView!

    init(html: String, baseURL: URL?, jobName: String) {
        self.htmlContent = html
        self.baseURL = baseURL
        self.printJobName = jobName
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        title = printJobName

        navigationItem.leftBarButtonItem = UIBarButtonItem(
            title: "Đóng",
            style: .done,
            target: self,
            action: #selector(closeTapped)
        )
        navigationItem.rightBarButtonItem = UIBarButtonItem(
            title: "In / Lưu PDF",
            style: .plain,
            target: self,
            action: #selector(printTapped)
        )

        let config = WKWebViewConfiguration()
        let suppressAutoPrint = WKUserScript(
            source: "window.print = function(){};",
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        config.userContentController.addUserScript(suppressAutoPrint)

        previewWebView = WKWebView(frame: .zero, configuration: config)
        previewWebView.translatesAutoresizingMaskIntoConstraints = false
        previewWebView.navigationDelegate = self
        view.addSubview(previewWebView)

        NSLayoutConstraint.activate([
            previewWebView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            previewWebView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            previewWebView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            previewWebView.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])

        previewWebView.loadHTMLString(htmlContent, baseURL: baseURL)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) { [weak self] in
            self?.presentAirPrint()
        }
    }

    @objc private func printTapped() {
        presentAirPrint()
    }

    private func presentAirPrint() {
        guard view.window != nil else { return }
        let printController = UIPrintInteractionController.shared
        let info = UIPrintInfo(dictionary: nil)
        info.outputType = .general
        info.jobName = printJobName
        printController.printInfo = info
        printController.printFormatter = previewWebView.viewPrintFormatter()
        if UIDevice.current.userInterfaceIdiom == .pad, let barItem = navigationItem.rightBarButtonItem {
            printController.present(from: barItem, animated: true, completionHandler: nil)
        } else {
            printController.present(animated: true, completionHandler: nil)
        }
    }

    @objc private func closeTapped() {
        dismiss(animated: true)
    }
}

// MARK: - Native Camera QR & Serial Barcode Scanner ViewController
final class SungoScannerViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var onResult: ((String?, String?, Error?) -> Void)?

    private let captureSession = AVCaptureSession()
    private let sessionQueue = DispatchQueue(label: "vn.sungo.erp.scanner")
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private var hasCompleted = false
    private var isTorchOn = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        setupCamera()
        setupOverlayUI()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        sessionQueue.async { [weak self] in
            guard let self = self, !self.captureSession.isRunning else { return }
            self.captureSession.startRunning()
        }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        sessionQueue.async { [weak self] in
            guard let self = self, self.captureSession.isRunning else { return }
            self.captureSession.stopRunning()
        }
    }

    private func setupCamera() {
        guard let videoDevice = AVCaptureDevice.default(for: .video),
              let videoInput = try? AVCaptureDeviceInput(device: videoDevice),
              captureSession.canAddInput(videoInput) else {
            return
        }
        captureSession.addInput(videoInput)

        let metadataOutput = AVCaptureMetadataOutput()
        guard captureSession.canAddOutput(metadataOutput) else { return }
        captureSession.addOutput(metadataOutput)
        metadataOutput.setMetadataObjectsDelegate(self, queue: DispatchQueue.main)

        let desiredTypes: [AVMetadataObject.ObjectType] = [
            .qr, .ean13, .ean8, .code128, .code39, .code93, .upce, .pdf417, .dataMatrix, .aztec, .interleaved2of5
        ]
        let supported = metadataOutput.availableMetadataObjectTypes
        metadataOutput.metadataObjectTypes = desiredTypes.filter { supported.contains($0) }

        let layer = AVCaptureVideoPreviewLayer(session: captureSession)
        layer.frame = view.bounds
        layer.videoGravity = .resizeAspectFill
        view.layer.addSublayer(layer)
        self.previewLayer = layer
    }

    private func setupOverlayUI() {
        // 1. Frosted Liquid Glass Top Status Pill
        let topHudBlur = UIVisualEffectView(effect: UIBlurEffect(style: .systemUltraThinMaterialDark))
        topHudBlur.translatesAutoresizingMaskIntoConstraints = false
        topHudBlur.layer.cornerRadius = 20
        topHudBlur.layer.cornerCurve = .continuous
        topHudBlur.clipsToBounds = true
        topHudBlur.layer.borderWidth = 0.8
        topHudBlur.layer.borderColor = UIColor.white.withAlphaComponent(0.28).cgColor
        view.addSubview(topHudBlur)

        let hudTitle = UILabel()
        hudTitle.translatesAutoresizingMaskIntoConstraints = false
        hudTitle.text = "Quét QR / Serial Thiết Bị"
        hudTitle.textColor = .white
        hudTitle.font = .systemFont(ofSize: 13, weight: .bold)
        topHudBlur.contentView.addSubview(hudTitle)

        // 2. Liquid Glass Viewport Reticle with Luminous Corner Brackets
        let frameBox = UIView()
        frameBox.translatesAutoresizingMaskIntoConstraints = false
        frameBox.layer.borderColor = UIColor.white.withAlphaComponent(0.24).cgColor
        frameBox.layer.borderWidth = 1.2
        frameBox.layer.cornerRadius = 28
        frameBox.layer.cornerCurve = .continuous
        frameBox.backgroundColor = UIColor.white.withAlphaComponent(0.03)
        view.addSubview(frameBox)

        let goldColor = UIColor(red: 251/255, green: 191/255, blue: 36/255, alpha: 1)
        let cornerSize: CGFloat = 34
        let cornerThickness: CGFloat = 3.5
        for (isLeft, isTop) in [(true, true), (false, true), (true, false), (false, false)] {
            let hBar = UIView()
            hBar.translatesAutoresizingMaskIntoConstraints = false
            hBar.backgroundColor = goldColor
            hBar.layer.cornerRadius = cornerThickness / 2
            frameBox.addSubview(hBar)

            let vBar = UIView()
            vBar.translatesAutoresizingMaskIntoConstraints = false
            vBar.backgroundColor = goldColor
            vBar.layer.cornerRadius = cornerThickness / 2
            frameBox.addSubview(vBar)

            NSLayoutConstraint.activate([
                hBar.widthAnchor.constraint(equalToConstant: cornerSize),
                hBar.heightAnchor.constraint(equalToConstant: cornerThickness),
                isLeft ? hBar.leadingAnchor.constraint(equalTo: frameBox.leadingAnchor, constant: 10)
                       : hBar.trailingAnchor.constraint(equalTo: frameBox.trailingAnchor, constant: -10),
                isTop ? hBar.topAnchor.constraint(equalTo: frameBox.topAnchor, constant: 10)
                      : hBar.bottomAnchor.constraint(equalTo: frameBox.bottomAnchor, constant: -10),

                vBar.widthAnchor.constraint(equalToConstant: cornerThickness),
                vBar.heightAnchor.constraint(equalToConstant: cornerSize),
                isLeft ? vBar.leadingAnchor.constraint(equalTo: frameBox.leadingAnchor, constant: 10)
                       : vBar.trailingAnchor.constraint(equalTo: frameBox.trailingAnchor, constant: -10),
                isTop ? vBar.topAnchor.constraint(equalTo: frameBox.topAnchor, constant: 10)
                      : vBar.bottomAnchor.constraint(equalTo: frameBox.bottomAnchor, constant: -10)
            ])
        }

        // 3. Frosted Liquid Glass Hint Pill
        let hintGlass = UIVisualEffectView(effect: UIBlurEffect(style: .systemUltraThinMaterialDark))
        hintGlass.translatesAutoresizingMaskIntoConstraints = false
        hintGlass.layer.cornerRadius = 18
        hintGlass.layer.cornerCurve = .continuous
        hintGlass.clipsToBounds = true
        hintGlass.layer.borderWidth = 0.8
        hintGlass.layer.borderColor = UIColor.white.withAlphaComponent(0.22).cgColor
        view.addSubview(hintGlass)

        let hintLabel = UILabel()
        hintLabel.translatesAutoresizingMaskIntoConstraints = false
        hintLabel.text = "Đưa mã QR hoặc Barcode Serial Tấm Pin / Inverter vào khung kính"
        hintLabel.textColor = UIColor.white.withAlphaComponent(0.95)
        hintLabel.font = .systemFont(ofSize: 13, weight: .semibold)
        hintLabel.textAlignment = .center
        hintLabel.numberOfLines = 2
        hintGlass.contentView.addSubview(hintLabel)

        // 4. Liquid Glass Close & Flash Torch Capsules
        let closeGlass = Self.makeGlassCapsuleButton(
            title: "Đóng",
            symbol: "xmark",
            tint: .white,
            target: self,
            action: #selector(cancelTapped)
        )
        view.addSubview(closeGlass)

        let torchGlass = Self.makeGlassCapsuleButton(
            title: "Flash",
            symbol: "bolt.fill",
            tint: goldColor,
            target: self,
            action: #selector(toggleTorch)
        )
        view.addSubview(torchGlass)

        NSLayoutConstraint.activate([
            topHudBlur.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            topHudBlur.centerYAnchor.constraint(equalTo: closeGlass.centerYAnchor),
            hudTitle.topAnchor.constraint(equalTo: topHudBlur.contentView.topAnchor, constant: 8),
            hudTitle.bottomAnchor.constraint(equalTo: topHudBlur.contentView.bottomAnchor, constant: -8),
            hudTitle.leadingAnchor.constraint(equalTo: topHudBlur.contentView.leadingAnchor, constant: 14),
            hudTitle.trailingAnchor.constraint(equalTo: topHudBlur.contentView.trailingAnchor, constant: -14),

            frameBox.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            frameBox.centerYAnchor.constraint(equalTo: view.centerYAnchor, constant: -18),
            frameBox.widthAnchor.constraint(equalToConstant: 268),
            frameBox.heightAnchor.constraint(equalToConstant: 268),

            hintGlass.topAnchor.constraint(equalTo: frameBox.bottomAnchor, constant: 22),
            hintGlass.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            hintGlass.leadingAnchor.constraint(greaterThanOrEqualTo: view.leadingAnchor, constant: 24),
            hintGlass.trailingAnchor.constraint(lessThanOrEqualTo: view.trailingAnchor, constant: -24),
            hintLabel.topAnchor.constraint(equalTo: hintGlass.contentView.topAnchor, constant: 10),
            hintLabel.bottomAnchor.constraint(equalTo: hintGlass.contentView.bottomAnchor, constant: -10),
            hintLabel.leadingAnchor.constraint(equalTo: hintGlass.contentView.leadingAnchor, constant: 16),
            hintLabel.trailingAnchor.constraint(equalTo: hintGlass.contentView.trailingAnchor, constant: -16),

            closeGlass.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 14),
            closeGlass.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),

            torchGlass.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 14),
            torchGlass.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16)
        ])
    }

    private static func makeGlassCapsuleButton(
        title: String,
        symbol: String,
        tint: UIColor,
        target: Any?,
        action: Selector
    ) -> UIVisualEffectView {
        let glass = UIVisualEffectView(effect: UIBlurEffect(style: .systemUltraThinMaterialDark))
        glass.translatesAutoresizingMaskIntoConstraints = false
        glass.layer.cornerRadius = 19
        glass.layer.cornerCurve = .continuous
        glass.clipsToBounds = true
        glass.layer.borderWidth = 0.8
        glass.layer.borderColor = UIColor.white.withAlphaComponent(0.28).cgColor

        var cfg = UIButton.Configuration.plain()
        cfg.title = title
        cfg.image = UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 12, weight: .bold))
        cfg.imagePadding = 5
        cfg.baseForegroundColor = tint
        cfg.contentInsets = NSDirectionalEdgeInsets(top: 9, leading: 13, bottom: 9, trailing: 13)
        let btn = UIButton(configuration: cfg)
        btn.translatesAutoresizingMaskIntoConstraints = false
        btn.addTarget(target, action: action, for: .touchUpInside)
        glass.contentView.addSubview(btn)

        NSLayoutConstraint.activate([
            btn.topAnchor.constraint(equalTo: glass.contentView.topAnchor),
            btn.bottomAnchor.constraint(equalTo: glass.contentView.bottomAnchor),
            btn.leadingAnchor.constraint(equalTo: glass.contentView.leadingAnchor),
            btn.trailingAnchor.constraint(equalTo: glass.contentView.trailingAnchor)
        ])
        return glass
    }

    @objc private func toggleTorch() {
        guard let device = AVCaptureDevice.default(for: .video), device.hasTorch else { return }
        do {
            try device.lockForConfiguration()
            isTorchOn.toggle()
            device.torchMode = isTorchOn ? .on : .off
            device.unlockForConfiguration()
        } catch {}
    }

    @objc private func cancelTapped() {
        guard !hasCompleted else { return }
        hasCompleted = true
        dismiss(animated: true) { [weak self] in
            self?.onResult?(nil, nil, NSError(domain: "SungoScanner", code: -1, userInfo: [NSLocalizedDescriptionKey: "Cancelled"]))
        }
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        guard !hasCompleted,
              let readable = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
              let stringValue = readable.stringValue,
              !stringValue.isEmpty else {
            return
        }
        hasCompleted = true
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        let format = readable.type.rawValue
        dismiss(animated: true) { [weak self] in
            self?.onResult?(stringValue, format, nil)
        }
    }
}

// MARK: - Native Vietnamese Speech Dictation Engine (Backs NSSpeechRecognitionUsageDescription)
final class SungoSpeechEngine {
    static let shared = SungoSpeechEngine()

    private let audioEngine = AVAudioEngine()
    private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
    private var recognitionTask: SFSpeechRecognitionTask?
    private var silenceTimer: Timer?
    private var maxDurationTimer: Timer?
    private var latestTranscript = ""
    private var completionHandler: ((Result<String, Error>) -> Void)?

    func startVietnameseDictation(completion: @escaping (Result<String, Error>) -> Void) {
        stopAndFinish(with: nil)

        SFSpeechRecognizer.requestAuthorization { [weak self] authStatus in
            guard authStatus == .authorized else {
                completion(.failure(NSError(
                    domain: "SungoSpeech",
                    code: 403,
                    userInfo: [NSLocalizedDescriptionKey: "Vui lòng cấp quyền Nhận dạng giọng nói cho SUNGO ERP trong Cài đặt iOS."]
                )))
                return
            }

            AVAudioSession.sharedInstance().requestRecordPermission { granted in
                guard granted else {
                    completion(.failure(NSError(
                        domain: "SungoSpeech",
                        code: 403,
                        userInfo: [NSLocalizedDescriptionKey: "Vui lòng cấp quyền Microphone cho SUNGO ERP trong Cài đặt iOS."]
                    )))
                    return
                }
                DispatchQueue.main.async {
                    self?.beginRecordingSession(completion: completion)
                }
            }
        }
    }

    func stopExplicitly() {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.stopAndFinish(with: .success(self.latestTranscript))
        }
    }

    private func beginRecordingSession(completion: @escaping (Result<String, Error>) -> Void) {
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "vi-VN")), recognizer.isAvailable else {
            completion(.failure(NSError(
                domain: "SungoSpeech",
                code: 503,
                userInfo: [NSLocalizedDescriptionKey: "Bộ nhận dạng giọng nói tiếng Việt hiện không khả dụng trên thiết bị này."]
            )))
            return
        }

        self.latestTranscript = ""
        self.completionHandler = completion

        do {
            let audioSession = AVAudioSession.sharedInstance()
            try audioSession.setCategory(.record, mode: .measurement, options: .duckOthers)
            try audioSession.setActive(true, options: .notifyOthersOnDeactivation)

            let request = SFSpeechAudioBufferRecognitionRequest()
            request.shouldReportPartialResults = true
            self.recognitionRequest = request

            let inputNode = audioEngine.inputNode
            inputNode.removeTap(onBus: 0)
            let recordingFormat = inputNode.outputFormat(forBus: 0)
            inputNode.installTap(onBus: 0, bufferSize: 1024, format: recordingFormat) { buffer, _ in
                request.append(buffer)
            }

            audioEngine.prepare()
            try audioEngine.start()

            maxDurationTimer = Timer.scheduledTimer(withTimeInterval: 12.0, repeats: false) { [weak self] _ in
                guard let self = self else { return }
                self.stopAndFinish(with: .success(self.latestTranscript))
            }

            recognitionTask = recognizer.recognitionTask(with: request) { [weak self] result, error in
                guard let self = self else { return }
                if let result = result {
                    self.latestTranscript = result.bestTranscription.formattedString
                    self.resetSilenceTimer()
                    if result.isFinal {
                        self.stopAndFinish(with: .success(self.latestTranscript))
                        return
                    }
                }
                if let error = error {
                    if !self.latestTranscript.isEmpty {
                        self.stopAndFinish(with: .success(self.latestTranscript))
                    } else {
                        self.stopAndFinish(with: .failure(error))
                    }
                }
            }
        } catch {
            stopAndFinish(with: .failure(error))
        }
    }

    private func resetSilenceTimer() {
        silenceTimer?.invalidate()
        silenceTimer = Timer.scheduledTimer(withTimeInterval: 1.8, repeats: false) { [weak self] _ in
            guard let self = self else { return }
            self.stopAndFinish(with: .success(self.latestTranscript))
        }
    }

    private func stopAndFinish(with result: Result<String, Error>?) {
        silenceTimer?.invalidate()
        silenceTimer = nil
        maxDurationTimer?.invalidate()
        maxDurationTimer = nil

        if audioEngine.isRunning {
            audioEngine.stop()
            audioEngine.inputNode.removeTap(onBus: 0)
        }
        recognitionRequest?.endAudio()
        recognitionRequest = nil
        recognitionTask?.cancel()
        recognitionTask = nil

        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)

        let cb = completionHandler
        completionHandler = nil
        if let result = result {
            cb?(result)
        }
    }
}

// MARK: - SUNGO Native Capacitor Plugin Bridge
@objc(SungoNativePlugin)
public class SungoNativePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SungoNativePlugin"
    public let jsName = "SungoNative"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getBiometricStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "loginToServer", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "biometricLogin", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearBiometricCredentials", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openErpSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "resumeActiveSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "returnToShell", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "fetchCompanyInfo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "checkServerReachable", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "scanBarcode", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "recognizeSpeech", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopSpeech", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "printCurrentPage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "previewAndPrintHtml", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "previewBase64File", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareBase64File", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "haptic", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startNativeCall", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "endNativeCall", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setNativeCallMuted", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setNativeCallSpeaker", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getNativeCallState", returnType: CAPPluginReturnPromise)
    ]

    private static weak var instance: SungoNativePlugin?

    public override func load() {
        super.load()
        SungoNativePlugin.instance = self
    }

    // Isolate public consumer shop domains (shop.sungo.vn / store.sungo.vn) out of B2B ERP WebView
    @objc public override func shouldOverrideLoad(_ navigationAction: WKNavigationAction) -> NSNumber? {
        guard let url = navigationAction.request.url,
              let host = url.host?.lowercased() else {
            return nil
        }
        if host.hasPrefix("shop.") || host.hasPrefix("store.") {
            DispatchQueue.main.async {
                UIApplication.shared.open(url, options: [:], completionHandler: nil)
            }
            return NSNumber(value: true)
        }
        return nil
    }

    static func emitApnsToken(_ token: String) {
        instance?.notifyListeners("apnsToken", data: ["token": token])
    }

    private static let lockedErpOrigin = "https://app.sungo.vn"

    static func emitNotificationOpen(url: String) {
        if let vc = instance?.bridge?.viewController as? SungoBridgeViewController {
            vc.queueNotificationOpen(path: url)
            return
        }
        guard let webView = instance?.bridge?.webView else { return }
        if let currentHost = webView.url?.host?.lowercased(), currentHost == "app.sungo.vn" {
            let safePath = url.hasPrefix("/") ? url : "/\(url)"
            if let dest = URL(string: "\(lockedErpOrigin)\(safePath)") {
                webView.load(URLRequest(url: dest))
            }
        }
    }

    static func emitNativeCallState(_ state: [String: Any]) {
        instance?.notifyListeners("nativeCallState", data: state)
        guard let webView = instance?.bridge?.webView,
              let jsonData = try? JSONSerialization.data(withJSONObject: state),
              let jsonStr = String(data: jsonData, encoding: .utf8) else {
            return
        }
        DispatchQueue.main.async {
            let js = "try { window.__SUNGO_NATIVE_CALL_STATE__ = \(jsonStr); window.dispatchEvent(new CustomEvent('sungo:native-call-state', { detail: \(jsonStr) })); } catch(e) {}"
            webView.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    private func isAllowedSungoOrigin(_ raw: String) -> String? {
        guard let url = URL(string: raw),
              url.scheme?.lowercased() == "https",
              let host = url.host?.lowercased(),
              host == "app.sungo.vn" else {
            return nil
        }
        return Self.lockedErpOrigin
    }

    @objc func getBiometricStatus(_ call: CAPPluginCall) {
        let context = LAContext()
        var authError: NSError?
        let canEval = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &authError)
        let bioType: String
        switch context.biometryType {
        case .touchID:
            bioType = "touchId"
        case .faceID:
            bioType = "faceId"
        default:
            bioType = "faceId"
        }

        let saved = SungoKeychainStore.shared.load()
        let activeSession = SungoSessionStore.shared.load()
        call.resolve([
            "available": canEval,
            "biometryType": bioType,
            "hasSavedCredentials": saved != nil,
            "hasActiveSession": activeSession != nil,
            "savedOrigin": Self.lockedErpOrigin,
            "savedUsername": saved?.username as Any
        ])
    }

    @objc func clearBiometricCredentials(_ call: CAPPluginCall) {
        SungoKeychainStore.shared.delete()
        SungoSessionStore.shared.delete()
        call.resolve(["success": true])
    }

    @objc func loginToServer(_ call: CAPPluginCall) {
        guard let username = call.getString("username"),
              let password = call.getString("password") else {
            call.reject("Thông tin đăng nhập không hợp lệ.")
            return
        }
        let origin = Self.lockedErpOrigin
        let saveBio = call.getBool("saveBiometric") ?? false

        performServerLogin(origin: origin, username: username, password: password) { result in
            switch result {
            case .success(let payload):
                if let ok = payload["success"] as? Bool, ok {
                    if saveBio {
                        SungoKeychainStore.shared.save(
                            .init(origin: origin, username: username, password: password)
                        )
                    }
                    DispatchQueue.main.async {
                        UINotificationFeedbackGenerator().notificationOccurred(.success)
                    }
                }
                call.resolve(payload)
            case .failure(let error):
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc func biometricLogin(_ call: CAPPluginCall) {
        guard let saved = SungoKeychainStore.shared.load() else {
            call.reject("Chưa có tài khoản được lưu cho Face ID.")
            return
        }

        let context = LAContext()
        context.localizedCancelTitle = "Nhập mật khẩu"
        let reason = "Xác thực sinh trắc học để đăng nhập nhanh vào SUNGO ERP (\(saved.username))"

        context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason) { [weak self] success, error in
            guard let self = self else { return }
            guard success else {
                call.reject(error?.localizedDescription ?? "Đã hủy xác thực sinh trắc học.")
                return
            }

            self.performServerLogin(origin: Self.lockedErpOrigin, username: saved.username, password: saved.password) { result in
                switch result {
                case .success(let payload):
                    var enriched = payload
                    enriched["origin"] = Self.lockedErpOrigin
                    if (payload["success"] as? Bool) != true {
                        SungoKeychainStore.shared.delete()
                        SungoSessionStore.shared.delete()
                    } else {
                        DispatchQueue.main.async {
                            UINotificationFeedbackGenerator().notificationOccurred(.success)
                        }
                    }
                    call.resolve(enriched)
                case .failure(let netErr):
                    call.reject(netErr.localizedDescription)
                }
            }
        }
    }

    private func performServerLogin(
        origin: String,
        username: String,
        password: String,
        completion: @escaping (Result<[String: Any], Error>) -> Void
    ) {
        guard let url = URL(string: "\(origin)/api/users/login") else {
            completion(.failure(NSError(domain: "SungoAuth", code: -1, userInfo: [NSLocalizedDescriptionKey: "URL không hợp lệ"])))
            return
        }

        var req = URLRequest(url: url, timeoutInterval: 15)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: [
            "username": username,
            "password": password
        ])

        URLSession.shared.dataTask(with: req) { data, _, error in
            if let error = error {
                completion(.failure(error))
                return
            }
            guard let data = data,
                  let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                completion(.failure(NSError(domain: "SungoAuth", code: -2, userInfo: [NSLocalizedDescriptionKey: "Phản hồi máy chủ không hợp lệ"])))
                return
            }
            completion(.success(json))
        }.resume()
    }

    @objc func openErpSession(_ call: CAPPluginCall) {
        guard let token = call.getString("token"),
              let sessionJson = call.getString("sessionJson") else {
            call.reject("Thiếu dữ liệu phiên đăng nhập.")
            return
        }
        let origin = Self.lockedErpOrigin
        let companyCode = call.getString("companyCode") ?? "HQ"

        DispatchQueue.main.async { [weak self] in
            if let vc = self?.bridge?.viewController as? SungoBridgeViewController {
                vc.stageSessionAndLoad(origin: origin, token: token, sessionJson: sessionJson, companyCode: companyCode)
                call.resolve(["success": true])
            } else {
                call.reject("Bridge ViewController chưa sẵn sàng.")
            }
        }
    }

    @objc func resumeActiveSession(_ call: CAPPluginCall) {
        guard let active = SungoSessionStore.shared.load(),
              !active.token.isEmpty else {
            call.resolve(["resumed": false])
            return
        }
        let origin = Self.lockedErpOrigin

        DispatchQueue.main.async { [weak self] in
            if let vc = self?.bridge?.viewController as? SungoBridgeViewController {
                vc.stageSessionAndLoad(
                    origin: origin,
                    token: active.token,
                    sessionJson: active.sessionJson,
                    companyCode: active.effectiveCompany
                )
                call.resolve(["resumed": true, "origin": origin])
            } else {
                call.resolve(["resumed": false])
            }
        }
    }

    @objc func returnToShell(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            if let vc = self?.bridge?.viewController as? SungoBridgeViewController {
                vc.clearSessionAndReturnToShell()
            }
            call.resolve(["success": true])
        }
    }

    @objc func fetchCompanyInfo(_ call: CAPPluginCall) {
        guard let rawOrigin = call.getString("origin"),
              let origin = isAllowedSungoOrigin(rawOrigin),
              let url = URL(string: "\(origin)/api/company-info") else {
            call.resolve([:])
            return
        }
        var req = URLRequest(url: url, timeoutInterval: 6)
        req.httpMethod = "GET"
        URLSession.shared.dataTask(with: req) { data, _, _ in
            if let data = data,
               let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                call.resolve(json)
            } else {
                call.resolve([:])
            }
        }.resume()
    }

    @objc func checkServerReachable(_ call: CAPPluginCall) {
        guard let url = URL(string: "\(Self.lockedErpOrigin)/manifest.json") else {
            call.resolve(["reachable": false])
            return
        }
        var req = URLRequest(url: url, timeoutInterval: 6)
        req.httpMethod = "HEAD"
        URLSession.shared.dataTask(with: req) { _, response, error in
            if error == nil, let http = response as? HTTPURLResponse, (200...499).contains(http.statusCode) {
                call.resolve(["reachable": true])
            } else {
                call.resolve(["reachable": false])
            }
        }.resume()
    }

    @objc func scanBarcode(_ call: CAPPluginCall) {
        let status = AVCaptureDevice.authorizationStatus(for: .video)
        let launchScanner = { [weak self] in
            DispatchQueue.main.async {
                guard let presenter = self?.bridge?.viewController else {
                    call.reject("Không thể mở giao diện Camera.")
                    return
                }
                let scannerVC = SungoScannerViewController()
                scannerVC.modalPresentationStyle = .fullScreen
                scannerVC.onResult = { code, format, err in
                    if let code = code {
                        call.resolve(["code": code, "format": format ?? "unknown"])
                    } else {
                        call.reject(err?.localizedDescription ?? "Cancelled")
                    }
                }
                presenter.present(scannerVC, animated: true)
            }
        }

        switch status {
        case .authorized:
            launchScanner()
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { granted in
                if granted {
                    launchScanner()
                } else {
                    call.reject("Vui lòng cấp quyền Camera trong Cài đặt iOS để quét mã QR / Serial.")
                }
            }
        default:
            call.reject("Quyền Camera đang bị tắt. Vui lòng bật quyền Camera cho SUNGO ERP trong Cài đặt iPhone.")
        }
    }

    @objc func recognizeSpeech(_ call: CAPPluginCall) {
        SungoSpeechEngine.shared.startVietnameseDictation { result in
            switch result {
            case .success(let transcript):
                call.resolve(["transcript": transcript])
            case .failure(let error):
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc func stopSpeech(_ call: CAPPluginCall) {
        SungoSpeechEngine.shared.stopExplicitly()
        call.resolve(["stopped": true])
    }

    @objc func printCurrentPage(_ call: CAPPluginCall) {
        let jobName = call.getString("jobName") ?? "SUNGO ERP"
        DispatchQueue.main.async { [weak self] in
            guard let webView = self?.bridge?.webView else {
                call.reject("WebView unavailable")
                return
            }
            let printController = UIPrintInteractionController.shared
            let info = UIPrintInfo(dictionary: nil)
            info.outputType = .general
            info.jobName = jobName
            printController.printInfo = info
            printController.printFormatter = webView.viewPrintFormatter()
            if UIDevice.current.userInterfaceIdiom == .pad {
                let rect = CGRect(x: webView.bounds.midX, y: 44, width: 1, height: 1)
                printController.present(from: rect, in: webView, animated: true) { _, completed, _ in
                    call.resolve(["printed": completed])
                }
            } else {
                printController.present(animated: true) { _, completed, _ in
                    call.resolve(["printed": completed])
                }
            }
        }
    }

    @objc func previewAndPrintHtml(_ call: CAPPluginCall) {
        guard let html = call.getString("html"), !html.isEmpty else {
            call.reject("Nội dung in trống.")
            return
        }
        let baseStr = call.getString("baseUrl") ?? "https://app.sungo.vn"
        let jobName = call.getString("jobName") ?? "Chứng từ SUNGO ERP"
        let baseURL = URL(string: baseStr)

        DispatchQueue.main.async { [weak self] in
            guard let presenter = self?.bridge?.viewController else {
                call.reject("Presenter unavailable")
                return
            }
            let previewVC = SungoPrintPreviewController(html: html, baseURL: baseURL, jobName: jobName)
            let nav = UINavigationController(rootViewController: previewVC)
            nav.modalPresentationStyle = .pageSheet
            presenter.present(nav, animated: true) {
                call.resolve(["success": true])
            }
        }
    }

    @objc func previewBase64File(_ call: CAPPluginCall) {
        guard let rawB64 = call.getString("base64"),
              let fileData = Data(base64Encoded: rawB64, options: .ignoreUnknownCharacters) else {
            call.reject("Dữ liệu chứng từ không hợp lệ.")
            return
        }
        let mime = (call.getString("mimeType") ?? "application/pdf").lowercased()
        var rawName = call.getString("filename") ?? "SUNGO_ChungTu.pdf"
        if !rawName.contains(".") {
            if mime.contains("png") {
                rawName += ".png"
            } else if mime.contains("jpg") || mime.contains("jpeg") {
                rawName += ".jpg"
            } else if mime.contains("sheet") || mime.contains("excel") {
                rawName += ".xlsx"
            } else {
                rawName += ".pdf"
            }
        }
        let safeName = rawName.replacingOccurrences(of: "/", with: "_")
        let fileURL = FileManager.default.temporaryDirectory.appendingPathComponent(safeName)

        do {
            try fileData.write(to: fileURL, options: .atomic)
        } catch {
            call.reject("Không thể lưu tệp xem trước: \(error.localizedDescription)")
            return
        }

        DispatchQueue.main.async { [weak self] in
            guard let presenter = self?.bridge?.viewController else {
                call.reject("Presenter unavailable")
                return
            }
            let qlVC = SungoQuickLookController(fileURL: fileURL)
            qlVC.modalPresentationStyle = .fullScreen
            presenter.present(qlVC, animated: true) {
                call.resolve(["previewed": true])
            }
        }
    }

    @objc func shareBase64File(_ call: CAPPluginCall) {
        guard let rawB64 = call.getString("base64"),
              let fileData = Data(base64Encoded: rawB64, options: .ignoreUnknownCharacters) else {
            call.reject("Dữ liệu tệp xuất ra không hợp lệ.")
            return
        }
        let rawName = call.getString("filename") ?? "SUNGO_Export.xlsx"
        let safeName = rawName.replacingOccurrences(of: "/", with: "_")
        let fileURL = FileManager.default.temporaryDirectory.appendingPathComponent(safeName)

        do {
            try fileData.write(to: fileURL, options: .atomic)
        } catch {
            call.reject("Không thể tạo tệp tạm: \(error.localizedDescription)")
            return
        }

        DispatchQueue.main.async { [weak self] in
            guard let presenter = self?.bridge?.viewController else {
                call.reject("Presenter unavailable")
                return
            }
            let activityVC = UIActivityViewController(activityItems: [fileURL], applicationActivities: nil)
            // Mandatory iPad popover anchor to prevent NSGenericException crash during Apple iPadOS Review
            if let popover = activityVC.popoverPresentationController {
                popover.sourceView = presenter.view
                popover.sourceRect = CGRect(
                    x: presenter.view.bounds.midX,
                    y: presenter.view.bounds.midY,
                    width: 1,
                    height: 1
                )
                popover.permittedArrowDirections = []
            }
            presenter.present(activityVC, animated: true) {
                call.resolve(["shared": true])
            }
        }
    }

    @objc func haptic(_ call: CAPPluginCall) {
        let style = call.getString("style") ?? "light"
        DispatchQueue.main.async {
            if style == "success" {
                UINotificationFeedbackGenerator().notificationOccurred(.success)
            } else if style == "error" {
                UINotificationFeedbackGenerator().notificationOccurred(.error)
            } else {
                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            }
            call.resolve()
        }
    }

    @objc func startNativeCall(_ call: CAPPluginCall) {
        let recipientId = call.getInt("recipient_id")
        let channelId = call.getInt("channel_id")
        let partnerName = call.getString("partner_name") ?? "Đồng nghiệp SUNGO"
        let partnerRole = call.getString("partner_role") ?? ""
        let callType = call.getString("call_type") ?? "DIRECT"

        SungoVoIPManager.shared.startOutgoingCallFromWeb(
            recipientId: recipientId,
            channelId: channelId,
            partnerName: partnerName,
            partnerRole: partnerRole,
            callType: callType
        ) { result in
            switch result {
            case .success:
                call.resolve(["success": true])
            case .failure(let err):
                call.reject(err.localizedDescription)
            }
        }
    }

    @objc func endNativeCall(_ call: CAPPluginCall) {
        SungoVoIPManager.shared.endActiveCallFromWeb()
        call.resolve(["success": true])
    }

    @objc func setNativeCallMuted(_ call: CAPPluginCall) {
        let muted = call.getBool("muted") ?? false
        SungoVoIPManager.shared.setMutedFromWeb(muted)
        call.resolve(["success": true, "muted": muted])
    }

    @objc func setNativeCallSpeaker(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? false
        SungoVoIPManager.shared.setSpeakerFromWeb(enabled)
        call.resolve(["success": true, "speaker": enabled])
    }

    @objc func getNativeCallState(_ call: CAPPluginCall) {
        call.resolve(SungoVoIPManager.shared.currentCallState())
    }
}


// MARK: - Native Collapsible Apple Liquid Glass Quick-Action Capsule (UIVisualEffectView)
final class SungoLiquidGlassDock: UIView {
    var onQuickScan: (() -> Void)?
    var onQuickPrint: (() -> Void)?
    weak var verticalOffsetConstraint: NSLayoutConstraint?

    private let blurView = UIVisualEffectView(effect: UIBlurEffect(style: .systemUltraThinMaterialDark))
    private let stack = UIStackView()
    private let scanBtn = UIButton(type: .system)
    private let printBtn = UIButton(type: .system)
    private let toggleBtn = UIButton(type: .system)
    private var isExpanded = false
    private var dragStartConstant: CGFloat = 132

    override init(frame: CGRect) {
        super.init(frame: frame)
        setupGlassHierarchy()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    private func setupGlassHierarchy() {
        layer.shadowColor = UIColor.black.cgColor
        layer.shadowOpacity = 0.36
        layer.shadowRadius = 14
        layer.shadowOffset = CGSize(width: 0, height: 6)

        blurView.translatesAutoresizingMaskIntoConstraints = false
        blurView.layer.cornerRadius = 21
        blurView.layer.cornerCurve = .continuous
        blurView.clipsToBounds = true
        blurView.layer.borderWidth = 0.9
        blurView.layer.borderColor = UIColor.white.withAlphaComponent(0.30).cgColor
        addSubview(blurView)

        stack.translatesAutoresizingMaskIntoConstraints = false
        stack.axis = .horizontal
        stack.alignment = .center
        stack.spacing = 4
        blurView.contentView.addSubview(stack)

        let symCfg = UIImage.SymbolConfiguration(pointSize: 14, weight: .bold)
        let gold = UIColor(red: 251/255, green: 191/255, blue: 36/255, alpha: 1)

        scanBtn.setImage(UIImage(systemName: "qrcode.viewfinder", withConfiguration: symCfg), for: .normal)
        scanBtn.tintColor = gold
        scanBtn.accessibilityLabel = "Quét mã QR / Serial"
        scanBtn.widthAnchor.constraint(equalToConstant: 36).isActive = true
        scanBtn.heightAnchor.constraint(equalToConstant: 36).isActive = true
        scanBtn.addTarget(self, action: #selector(handleScanTap), for: .touchUpInside)

        printBtn.setImage(UIImage(systemName: "printer.fill", withConfiguration: symCfg), for: .normal)
        printBtn.tintColor = .white
        printBtn.accessibilityLabel = "In chứng từ AirPrint"
        printBtn.widthAnchor.constraint(equalToConstant: 36).isActive = true
        printBtn.heightAnchor.constraint(equalToConstant: 36).isActive = true
        printBtn.addTarget(self, action: #selector(handlePrintTap), for: .touchUpInside)

        toggleBtn.tintColor = gold
        toggleBtn.widthAnchor.constraint(equalToConstant: 34).isActive = true
        toggleBtn.heightAnchor.constraint(equalToConstant: 36).isActive = true
        toggleBtn.addTarget(self, action: #selector(handleToggleTap), for: .touchUpInside)

        stack.addArrangedSubview(scanBtn)
        stack.addArrangedSubview(printBtn)
        stack.addArrangedSubview(toggleBtn)

        NSLayoutConstraint.activate([
            blurView.topAnchor.constraint(equalTo: topAnchor),
            blurView.bottomAnchor.constraint(equalTo: bottomAnchor),
            blurView.leadingAnchor.constraint(equalTo: leadingAnchor),
            blurView.trailingAnchor.constraint(equalTo: trailingAnchor),

            stack.topAnchor.constraint(equalTo: blurView.contentView.topAnchor, constant: 3),
            stack.bottomAnchor.constraint(equalTo: blurView.contentView.bottomAnchor, constant: -3),
            stack.leadingAnchor.constraint(equalTo: blurView.contentView.leadingAnchor, constant: 5),
            stack.trailingAnchor.constraint(equalTo: blurView.contentView.trailingAnchor, constant: -5)
        ])

        let pan = UIPanGestureRecognizer(target: self, action: #selector(handleVerticalDrag(_:)))
        addGestureRecognizer(pan)

        applyExpansionState(animated: false)
    }

    func setDockVisible(_ visible: Bool) {
        guard isHidden == visible else { return }
        if visible {
            alpha = 0
            isHidden = false
            UIView.animate(withDuration: 0.25) { self.alpha = 1 }
        } else {
            isExpanded = false
            applyExpansionState(animated: false)
            isHidden = true
        }
    }

    private func applyExpansionState(animated: Bool) {
        let symCfg = UIImage.SymbolConfiguration(pointSize: 13, weight: .bold)
        let toggleIcon = isExpanded ? "chevron.compact.right" : "qrcode.viewfinder"
        toggleBtn.setImage(UIImage(systemName: toggleIcon, withConfiguration: symCfg), for: .normal)
        toggleBtn.tintColor = isExpanded
            ? UIColor.white.withAlphaComponent(0.75)
            : UIColor(red: 251/255, green: 191/255, blue: 36/255, alpha: 1)

        let changes = {
            self.scanBtn.isHidden = !self.isExpanded
            self.printBtn.isHidden = !self.isExpanded
            self.blurView.alpha = self.isExpanded ? 1.0 : 0.86
            self.layoutIfNeeded()
        }
        if animated {
            UIView.animate(
                withDuration: 0.28,
                delay: 0,
                usingSpringWithDamping: 0.78,
                initialSpringVelocity: 0.5,
                options: [.curveEaseInOut],
                animations: changes
            )
        } else {
            changes()
        }
    }

    @objc private func handleToggleTap() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        isExpanded.toggle()
        applyExpansionState(animated: true)
    }

    @objc private func handleScanTap() {
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        isExpanded = false
        applyExpansionState(animated: true)
        onQuickScan?()
    }

    @objc private func handlePrintTap() {
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        isExpanded = false
        applyExpansionState(animated: true)
        onQuickPrint?()
    }

    @objc private func handleVerticalDrag(_ gesture: UIPanGestureRecognizer) {
        guard let superview = superview, let constraint = verticalOffsetConstraint else { return }
        switch gesture.state {
        case .began:
            dragStartConstant = constraint.constant
        case .changed:
            let deltaY = gesture.translation(in: superview).y
            let minTop: CGFloat = 68
            let maxTop = max(minTop, superview.safeAreaLayoutGuide.layoutFrame.height - 110)
            constraint.constant = min(max(dragStartConstant + deltaY, minTop), maxTop)
        default:
            break
        }
    }
}
