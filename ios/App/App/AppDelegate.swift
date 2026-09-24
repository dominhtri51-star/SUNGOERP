import UIKit
import Capacitor
import CallKit
import PushKit
import AVFoundation

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Khởi tạo CallKit và PushKit VoIP cho cuộc gọi hệ thống iPhone
        CallKitManager.shared.setup()
        PushKitManager.shared.setup()
        return true
    }

    func applicationWillResignActive(_ application: UIApplication) {}
    func applicationDidEnterBackground(_ application: UIApplication) {}
    func applicationWillEnterForeground(_ application: UIApplication) {}
    func applicationDidBecomeActive(_ application: UIApplication) {}
    func applicationWillTerminate(_ application: UIApplication) {}

    func application(_ application: UIApplication,
                     configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default Configuration",
                                          sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}

// MARK: - CallKit Manager (Quản lý màn hình cuộc gọi iPhone toàn màn hình)
class CallKitManager: NSObject, CXProviderDelegate {
    static let shared = CallKitManager()
    
    private var provider: CXProvider?
    private let callController = CXCallController()
    private(set) var activeCallUUID: UUID?
    private(set) var activeCallId: String?
    
    func setup() {
        let config = CXProviderConfiguration()
        config.localizedName = "SUNGO ERP"
        config.supportsVideo = true
        config.maximumCallsPerCallGroup = 1
        config.supportedHandleTypes = [.generic]
        
        provider = CXProvider(configuration: config)
        provider?.setDelegate(self, queue: nil)
    }
    
    func reportIncomingCall(uuid: UUID, callId: String, callerName: String, hasVideo: Bool, completion: @escaping (Error?) -> Void) {
        self.activeCallUUID = uuid
        self.activeCallId = callId
        
        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: callerName)
        update.localizedCallerName = callerName
        update.hasVideo = hasVideo
        update.supportsHolding = false
        update.supportsGrouping = false
        update.supportsUngrouping = false
        update.supportsDTMF = false
        
        provider?.reportNewIncomingCall(with: uuid, update: update) { [weak self] error in
            if let error = error {
                print("[CallKit] Error reporting incoming call: \(error.localizedDescription)")
                self?.activeCallUUID = nil
                self?.activeCallId = nil
            }
            completion(error)
        }
    }
    
    func endCall() {
        guard let uuid = activeCallUUID else { return }
        let endAction = CXEndCallAction(call: uuid)
        let transaction = CXTransaction(action: endAction)
        callController.request(transaction) { [weak self] error in
            if let error = error {
                print("[CallKit] Error requesting endCall: \(error.localizedDescription)")
            }
            self?.activeCallUUID = nil
            self?.activeCallId = nil
        }
    }
    
    // MARK: - CXProviderDelegate
    func providerDidReset(_ provider: CXProvider) {
        activeCallUUID = nil
        activeCallId = nil
    }
    
    func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        // Kích hoạt Audio Session cho WebRTC
        let audioSession = AVAudioSession.sharedInstance()
        do {
            try audioSession.setCategory(.playAndRecord, mode: .videoChat, options: [.allowBluetooth, .defaultToSpeaker])
            try audioSession.setActive(true)
        } catch {
            print("[CallKit] Audio session error: \(error)")
        }
        
        action.fulfill()
        
        // Bắn sự kiện sang Webview để kết nối WebRTC ngay khi trượt nghe
        DispatchQueue.main.async {
            let callId = self.activeCallId ?? ""
            CallKitPlugin.emitAnswerEvent(callId: callId)
        }
    }
    
    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        let callId = self.activeCallId ?? ""
        activeCallUUID = nil
        activeCallId = nil
        
        action.fulfill()
        
        // Bắn sự kiện dừng/từ chối cuộc gọi sang Webview
        DispatchQueue.main.async {
            CallKitPlugin.emitEndEvent(callId: callId)
        }
    }
    
    func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        print("[CallKit] Audio session activated")
    }
    
    func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
        print("[CallKit] Audio session deactivated")
    }
}

// MARK: - PushKit VoIP Manager (Đánh thức app và reo chuông khi app tắt hoàn toàn)
class PushKitManager: NSObject, PKPushRegistryDelegate {
    static let shared = PushKitManager()
    
    private var voipRegistry: PKPushRegistry?
    private(set) var voipTokenHex: String?
    
    func setup() {
        voipRegistry = PKPushRegistry(queue: DispatchQueue.main)
        voipRegistry?.delegate = self
        voipRegistry?.desiredPushTypes = [.voIP]
    }
    
    // Nhận VoIP Device Token từ APNs
    func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
        guard type == .voIP else { return }
        let token = pushCredentials.token.map { String(format: "%02.2hhx", $0) }.joined()
        self.voipTokenHex = token
        print("[PushKit] VoIP Token: \(token)")
        
        DispatchQueue.main.async {
            CallKitPlugin.emitTokenEvent(token: token)
        }
    }
    
    // Khi có cuộc gọi VoIP push đến (kể cả khi iPhone khóa màn hình hoặc app tắt hẳn)
    func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload, for type: PKPushType, completion: @escaping () -> Void) {
        guard type == .voIP else {
            completion()
            return
        }
        
        let dict = payload.dictionaryPayload
        let callId = dict["call_id"] as? String ?? UUID().uuidString
        let callerName = dict["caller_name"] as? String ?? (dict["caller"] as? [String: Any])?["full_name"] as? String ?? "Đồng nghiệp SUNGO"
        let callType = dict["call_type"] as? String ?? "VOICE"
        let hasVideo = (callType == "VIDEO")
        
        let callUUID = UUID(uuidString: callId) ?? UUID()
        
        // Bắt buộc kích hoạt CallKit ngay lập tức theo chuẩn của Apple
        CallKitManager.shared.reportIncomingCall(uuid: callUUID, callId: callId, callerName: callerName, hasVideo: hasVideo) { _ in
            completion()
        }
    }
}

// MARK: - Capacitor Native Plugin Bridge (Kết nối với JavaScript của SUNGO ERP)
@objc(CallKitPlugin)
public class CallKitPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "CallKitPlugin"
    public let jsName = "CallKit"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getVoipToken", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "endCall", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "reportIncomingCall", returnType: CAPPluginReturnPromise)
    ]
    
    private static weak var instance: CallKitPlugin?
    
    public override func load() {
        super.load()
        CallKitPlugin.instance = self
    }
    
    @objc func getVoipToken(_ call: CAPPluginCall) {
        let token = PushKitManager.shared.voipTokenHex ?? ""
        call.resolve(["token": token])
    }
    
    @objc func endCall(_ call: CAPPluginCall) {
        CallKitManager.shared.endCall()
        call.resolve(["success": true])
    }
    
    @objc func reportIncomingCall(_ call: CAPPluginCall) {
        let callId = call.getString("callId") ?? UUID().uuidString
        let callerName = call.getString("callerName") ?? "Cuộc gọi SUNGO"
        let hasVideo = call.getBool("hasVideo") ?? false
        let uuid = UUID(uuidString: callId) ?? UUID()
        
        CallKitManager.shared.reportIncomingCall(uuid: uuid, callId: callId, callerName: callerName, hasVideo: hasVideo) { error in
            if let error = error {
                call.reject(error.localizedDescription)
            } else {
                call.resolve(["callId": callId])
            }
        }
    }
    
    static func emitTokenEvent(token: String) {
        instance?.notifyListeners("voipToken", data: ["token": token])
        let js = "window.dispatchEvent(new CustomEvent('sungo:voip-token', { detail: { token: '\(token)' } }));"
        instance?.bridge?.webView?.evaluateJavaScript(js, completionHandler: nil)
    }
    
    static func emitAnswerEvent(callId: String) {
        instance?.notifyListeners("callAnswered", data: ["callId": callId])
        let js = "window.dispatchEvent(new CustomEvent('sungo:native-call-answer', { detail: { call_id: '\(callId)' } }));"
        instance?.bridge?.webView?.evaluateJavaScript(js, completionHandler: nil)
    }
    
    static func emitEndEvent(callId: String) {
        instance?.notifyListeners("callEnded", data: ["callId": callId])
        let js = "window.dispatchEvent(new CustomEvent('sungo:native-call-end', { detail: { call_id: '\(callId)' } }));"
        instance?.bridge?.webView?.evaluateJavaScript(js, completionHandler: nil)
    }
}
