import UIKit
import Capacitor
import UserNotifications

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {

    var window: UIWindow?

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        SungoVoIPManager.shared.start()
        return true
    }

    func application(
        _ application: UIApplication,
        didReceiveRemoteNotification userInfo: [AnyHashable: Any],
        fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
    ) {
        if let sigType = userInfo["signal_type"] as? String, sigType == "CALL_CANCELLED" {
            let callId = (userInfo["call_id"] as? String) ?? ""
            let reason = (userInfo["reason"] as? String) ?? "CALL_ENDED"
            SungoVoIPManager.shared.handleRemoteCallCancelled(callId: callId, reason: reason)
            completionHandler(.newData)
            return
        }
        completionHandler(.noData)
    }

    // MARK: - APNs Remote Notifications (Standard Push v1.0)

    func application(
        _ application: UIApplication,
        didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
    ) {
        let tokenHex = deviceToken.map { String(format: "%02.2hhx", $0) }.joined()
        SungoPushManager.shared.handleApnsDeviceToken(tokenHex)
    }

    func application(
        _ application: UIApplication,
        didFailToRegisterForRemoteNotificationsWithError error: Error
    ) {
        print("[SUNGO APNs] Registration failed: \(error.localizedDescription)")
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .list, .sound, .badge])
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let userInfo = response.notification.request.content.userInfo
        let targetUrl = (userInfo["url"] as? String) ?? "/dashboard.html#workplace"
        DispatchQueue.main.async {
            SungoNativePlugin.emitNotificationOpen(url: targetUrl)
        }
        completionHandler()
    }

    // MARK: - URL & Universal Links Forwarding

    func application(
        _ app: UIApplication,
        open url: URL,
        options: [UIApplication.OpenURLOptionsKey: Any] = [:]
    ) -> Bool {
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(
        _ application: UIApplication,
        continue userActivity: NSUserActivity,
        restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void
    ) -> Bool {
        return ApplicationDelegateProxy.shared.application(
            application,
            continue: userActivity,
            restorationHandler: restorationHandler
        )
    }

    // MARK: - UIScene Session Lifecycle

    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let config = UISceneConfiguration(
            name: "Default Configuration",
            sessionRole: connectingSceneSession.role
        )
        config.delegateClass = SceneDelegate.self
        return config
    }
}

// MARK: - APNs Push Manager & Server Token Sync
final class SungoPushManager {
    static let shared = SungoPushManager()

    private(set) var apnsTokenHex: String?
    private var activeOrigin: String?
    private var activeJwt: String?

    private init() {}

    func setActiveSession(origin: String, jwt: String) {
        self.activeOrigin = origin
        self.activeJwt = jwt
        requestPermissionAndRegister()
        if let token = apnsTokenHex, !token.isEmpty {
            syncTokenToBackend(token: token)
        }
        SungoVoIPManager.shared.syncTokenToBackend()
        SungoVoIPManager.shared.requestMicrophonePermissionIfNeeded()
    }

    func clearActiveSession() {
        let prevOrigin = activeOrigin
        let prevJwt = activeJwt
        if let token = apnsTokenHex, let origin = prevOrigin {
            unregisterTokenFromBackend(origin: origin, token: token)
        }
        SungoVoIPManager.shared.unregisterTokenFromBackend(origin: prevOrigin, jwt: prevJwt)
        self.activeJwt = nil
    }

    func requestPermissionAndRegister() {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge, .sound]) { granted, _ in
            guard granted else { return }
            DispatchQueue.main.async {
                UIApplication.shared.registerForRemoteNotifications()
            }
        }
    }

    func handleApnsDeviceToken(_ token: String) {
        self.apnsTokenHex = token
        DispatchQueue.main.async {
            SungoNativePlugin.emitApnsToken(token)
        }
        syncTokenToBackend(token: token)
    }

    private func syncTokenToBackend(token: String) {
        guard let origin = activeOrigin,
              let jwt = activeJwt,
              !jwt.isEmpty,
              let url = URL(string: "\(origin)/api/notifications/apns-register") else {
            return
        }

        var req = URLRequest(url: url, timeoutInterval: 12)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(jwt)", forHTTPHeaderField: "Authorization")

        // TestFlight & App Store both use APNs production; only Xcode Debug builds use sandbox.
        #if DEBUG
        let isSandbox = true
        #else
        let isSandbox = false
        #endif

        let payload: [String: Any] = [
            "token": token,
            "platform": "ios",
            "bundle_id": Bundle.main.bundleIdentifier ?? "vn.sungo.erp",
            "environment": isSandbox ? "sandbox" : "production"
        ]
        req.httpBody = try? JSONSerialization.data(withJSONObject: payload)
        URLSession.shared.dataTask(with: req) { _, _, _ in }.resume()
    }

    private func unregisterTokenFromBackend(origin: String, token: String) {
        guard let url = URL(string: "\(origin)/api/notifications/apns-unregister") else { return }
        var req = URLRequest(url: url, timeoutInterval: 8)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let jwt = activeJwt, !jwt.isEmpty {
            req.setValue("Bearer \(jwt)", forHTTPHeaderField: "Authorization")
        }
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["token": token])
        URLSession.shared.dataTask(with: req) { _, _, _ in }.resume()
    }
}
