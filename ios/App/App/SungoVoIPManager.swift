import Foundation
import UIKit
import AVFoundation
import PushKit
import CallKit

/// Apple PushKit + CallKit coordinator for SUNGO ERP.
/// Guarantees iOS 13+ strict compliance: every VoIP push immediately reports a CallKit call,
/// cancels/multi-device answers dismiss ringing via Silent APNs + lightweight watchdog,
/// and audio runs directly through `SungoNativeWebRTCEngine`.
final class SungoVoIPManager: NSObject {
    static let shared = SungoVoIPManager()

    private struct TrackedCall {
        let uuid: UUID
        var callId: String
        let isIncoming: Bool
        let callType: String
        let partnerId: Int?
        let channelId: Int?
        let partnerName: String
        let partnerRole: String
        var isAnswered: Bool
    }

    private var voipRegistry: PKPushRegistry?
    private let provider: CXProvider
    private let callController = CXCallController()

    private(set) var voipTokenHex: String?
    private var activeCall: TrackedCall?
    private var ringingWatchdog: DispatchSourceTimer?
    private var started = false

    private override init() {
        let config = CXProviderConfiguration()
        config.supportsVideo = false
        config.maximumCallsPerCallGroup = 1
        config.maximumCallGroups = 1
        config.supportedHandleTypes = [.generic]
        config.includesCallsInRecents = true
        if let appIcon = UIImage(named: "AppIcon") ?? UIImage(systemName: "phone.fill") {
            config.iconTemplateImageData = appIcon.pngData()
        }
        self.provider = CXProvider(configuration: config)
        super.init()

        self.provider.setDelegate(self, queue: nil)
        bindWebRTCCallbacks()
    }

    func start() {
        guard !started else { return }
        started = true
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let registry = PKPushRegistry(queue: .main)
            registry.delegate = self
            registry.desiredPushTypes = [.voIP]
            self.voipRegistry = registry
        }
    }

    private func bindWebRTCCallbacks() {
        let engine = SungoNativeWebRTCEngine.shared

        engine.onCallIdAssigned = { [weak self] realCallId in
            guard let self = self, var tracked = self.activeCall else { return }
            tracked.callId = realCallId
            self.activeCall = tracked
        }

        engine.onCallConnected = { [weak self] callId in
            guard let self = self, let tracked = self.activeCall, tracked.callId == callId else { return }
            if !tracked.isIncoming {
                self.provider.reportOutgoingCall(with: tracked.uuid, connectedAt: Date())
            }
        }

        engine.onRemoteEnded = { [weak self] callId, reason in
            guard let self = self, let tracked = self.activeCall, tracked.callId == callId else { return }
            self.stopRingingWatchdog()
            let cxReason: CXCallEndedReason = (reason == "ICE_FAILED") ? .failed : .remoteEnded
            self.provider.reportCall(with: tracked.uuid, endedAt: Date(), reason: cxReason)
            self.activeCall = nil
        }

        engine.onStateChanged = { state in
            SungoNativePlugin.emitNativeCallState(state)
        }
    }

    // MARK: - VoIP Token Sync

    func syncTokenToBackend() {
        guard let token = voipTokenHex, !token.isEmpty,
              let session = SungoSessionStore.shared.load(),
              !session.token.isEmpty,
              let url = URL(string: "\(session.origin)/api/workplace/voip-token") else {
            return
        }

        var req = URLRequest(url: url, timeoutInterval: 12)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(session.token)", forHTTPHeaderField: "Authorization")

        #if DEBUG
        let env = "sandbox"
        #else
        let env = "production"
        #endif

        let payload: [String: Any] = [
            "token": token,
            "platform": "ios",
            "bundle_id": Bundle.main.bundleIdentifier ?? "vn.sungo.erp",
            "environment": env
        ]
        req.httpBody = try? JSONSerialization.data(withJSONObject: payload)
        URLSession.shared.dataTask(with: req) { _, _, _ in }.resume()
    }

    func unregisterTokenFromBackend(origin: String?, jwt: String?) {
        guard let token = voipTokenHex, !token.isEmpty,
              let origin = origin,
              let url = URL(string: "\(origin)/api/workplace/voip-token/unregister") else {
            return
        }
        var req = URLRequest(url: url, timeoutInterval: 8)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let jwt = jwt, !jwt.isEmpty {
            req.setValue("Bearer \(jwt)", forHTTPHeaderField: "Authorization")
        }
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["token": token])
        URLSession.shared.dataTask(with: req) { _, _, _ in }.resume()
    }

    func requestMicrophonePermissionIfNeeded() {
        let session = AVAudioSession.sharedInstance()
        if session.recordPermission == .undetermined {
            session.requestRecordPermission { _ in }
        }
    }

    // MARK: - Silent Cancel Handling (from Silent APNs or Watchdog)

    func handleRemoteCallCancelled(callId: String, reason: String) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, let tracked = self.activeCall else { return }
            if !callId.isEmpty && tracked.callId != callId { return }
            // Never kill a call that THIS device already answered when server broadcasts CALL_ACCEPT.
            if tracked.isAnswered && reason.uppercased().contains("ACCEPT") { return }
            self.stopRingingWatchdog()
            let cxReason: CXCallEndedReason = reason.uppercased().contains("ACCEPT") ? .answeredElsewhere : .remoteEnded
            self.provider.reportCall(with: tracked.uuid, endedAt: Date(), reason: cxReason)
            SungoNativeWebRTCEngine.shared.endCall(notifyServer: false)
            self.activeCall = nil
        }
    }

    // MARK: - Controls from WebView (SungoNativePlugin)

    func startOutgoingCallFromWeb(
        recipientId: Int?,
        channelId: Int?,
        partnerName: String,
        partnerRole: String,
        callType: String,
        completion: @escaping (Result<Void, Error>) -> Void
    ) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            if self.activeCall != nil {
                let err = NSError(domain: "SungoVoIP", code: 409, userInfo: [NSLocalizedDescriptionKey: "Đang có cuộc gọi khác hoạt động"])
                completion(.failure(err))
                return
            }

            self.requestMicrophonePermissionIfNeeded()

            let uuid = UUID()
            let safeName = partnerName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "Đồng nghiệp SUNGO" : partnerName
            self.activeCall = TrackedCall(
                uuid: uuid,
                callId: "",
                isIncoming: false,
                callType: callType.uppercased() == "GROUP" ? "GROUP" : "DIRECT",
                partnerId: recipientId,
                channelId: channelId,
                partnerName: safeName,
                partnerRole: partnerRole,
                isAnswered: true
            )

            let handle = CXHandle(type: .generic, value: safeName)
            let startAction = CXStartCallAction(call: uuid, handle: handle)
            startAction.isVideo = false
            startAction.contactIdentifier = safeName

            let tx = CXTransaction(action: startAction)
            self.callController.request(tx) { [weak self] err in
                if let err = err {
                    self?.activeCall = nil
                    completion(.failure(err))
                } else {
                    completion(.success(()))
                }
            }
        }
    }

    func endActiveCallFromWeb() {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            if let tracked = self.activeCall {
                let endAction = CXEndCallAction(call: tracked.uuid)
                self.callController.request(CXTransaction(action: endAction)) { _ in }
            } else {
                SungoNativeWebRTCEngine.shared.endCall(notifyServer: true)
            }
        }
    }

    func setMutedFromWeb(_ muted: Bool) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, let tracked = self.activeCall else { return }
            let muteAction = CXSetMutedCallAction(call: tracked.uuid, muted: muted)
            self.callController.request(CXTransaction(action: muteAction)) { _ in }
        }
    }

    func setSpeakerFromWeb(_ enabled: Bool) {
        SungoNativeWebRTCEngine.shared.setSpeaker(enabled)
    }

    func currentCallState() -> [String: Any] {
        return SungoNativeWebRTCEngine.shared.currentStateDictionary()
    }

    // MARK: - Ringing Watchdog (Detects Cancel / Multi-Device Answer while Ringing)

    private func startRingingWatchdog(callId: String, uuid: UUID) {
        stopRingingWatchdog()
        guard let session = SungoSessionStore.shared.load() else { return }

        var ticks = 0
        let timer = DispatchSource.makeTimerSource(queue: .global(qos: .utility))
        timer.schedule(deadline: .now() + .milliseconds(700), repeating: .milliseconds(1500))
        timer.setEventHandler { [weak self] in
            guard let self = self else { return }
            ticks += 1
            if ticks > 32 { // ~48s max ringing timeout
                DispatchQueue.main.async {
                    guard let tracked = self.activeCall, tracked.uuid == uuid, !tracked.isAnswered else { return }
                    self.stopRingingWatchdog()
                    self.provider.reportCall(with: uuid, endedAt: Date(), reason: .unanswered)
                    self.activeCall = nil
                }
                return
            }

            let encodedId = callId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? callId
            guard let url = URL(string: "\(session.origin)/api/workplace/calls/status?call_id=\(encodedId)&_=\(Int(Date().timeIntervalSince1970 * 1000))") else { return }
            var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 6)
            req.setValue("Bearer \(session.token)", forHTTPHeaderField: "Authorization")
            URLSession.shared.dataTask(with: req) { data, _, _ in
                guard let data = data,
                      let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                      let call = json["call"] as? [String: Any],
                      let status = (call["status"] as? String)?.uppercased() else {
                    return
                }
                if status == "ENDED" || status == "REJECTED" || status == "BUSY" || status == "ACCEPTED" {
                    DispatchQueue.main.async {
                        guard let tracked = self.activeCall, tracked.uuid == uuid, !tracked.isAnswered else { return }
                        self.stopRingingWatchdog()
                        let reason: CXCallEndedReason = (status == "ACCEPTED") ? .answeredElsewhere : .remoteEnded
                        self.provider.reportCall(with: uuid, endedAt: Date(), reason: reason)
                        self.activeCall = nil
                    }
                }
            }.resume()
        }
        timer.resume()
        ringingWatchdog = timer
    }

    private func stopRingingWatchdog() {
        ringingWatchdog?.cancel()
        ringingWatchdog = nil
    }
}

// MARK: - PKPushRegistryDelegate
extension SungoVoIPManager: PKPushRegistryDelegate {
    func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
        guard type == .voIP else { return }
        let tokenHex = pushCredentials.token.map { String(format: "%02.2hhx", $0) }.joined()
        self.voipTokenHex = tokenHex
        syncTokenToBackend()
    }

    func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
        guard type == .voIP else { return }
        let session = SungoSessionStore.shared.load()
        unregisterTokenFromBackend(origin: session?.origin, jwt: session?.token)
        self.voipTokenHex = nil
    }

    func pushRegistry(
        _ registry: PKPushRegistry,
        didReceiveIncomingPushWith payload: PKPushPayload,
        for type: PKPushType,
        completion: @escaping () -> Void
    ) {
        guard type == .voIP else {
            completion()
            return
        }

        let dict = payload.dictionaryPayload
        let callId = (dict["call_id"] as? String) ?? ""
        let callerNameRaw = (dict["caller_name"] as? String) ?? "Đồng nghiệp SUNGO"
        let callerRole = (dict["caller_role"] as? String) ?? "SUNGO Workplace"
        let callType = (dict["call_type"] as? String) ?? "DIRECT"
        let channelName = dict["channel_name"] as? String
        let callerId = (dict["caller_id"] as? NSNumber)?.intValue
        let channelId = (dict["channel_id"] as? NSNumber)?.intValue

        let displayName: String
        if callType.uppercased() == "GROUP", let ch = channelName, !ch.isEmpty {
            displayName = "\(callerNameRaw) (\(ch))"
        } else {
            displayName = callerNameRaw
        }

        let uuid = UUID()
        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: displayName)
        update.localizedCallerName = displayName
        update.hasVideo = false
        update.supportsHolding = false
        update.supportsGrouping = false
        update.supportsUngrouping = false
        update.supportsDTMF = false

        // iOS 13+ strict mandate: MUST synchronously call reportNewIncomingCall on every VoIP push.
        provider.reportNewIncomingCall(with: uuid, update: update) { [weak self] error in
            if let error = error {
                print("[SUNGO VoIP] reportNewIncomingCall failed: \(error.localizedDescription)")
                completion()
                return
            }

            guard let self = self else {
                completion()
                return
            }

            if callId.isEmpty {
                // Safety fallback: immediately end invalid push cleanly after satisfying CallKit rule.
                self.provider.reportCall(with: uuid, endedAt: Date(), reason: .failed)
                completion()
                return
            }

            if self.activeCall != nil {
                // Already in another active call — satisfy iOS 13+ CallKit mandate then dismiss busy call without interrupting current call.
                self.provider.reportCall(with: uuid, endedAt: Date(), reason: .remoteEnded)
                completion()
                return
            }

            self.activeCall = TrackedCall(
                uuid: uuid,
                callId: callId,
                isIncoming: true,
                callType: callType.uppercased() == "GROUP" ? "GROUP" : "DIRECT",
                partnerId: callerId,
                channelId: channelId,
                partnerName: displayName,
                partnerRole: callerRole,
                isAnswered: false
            )
            self.startRingingWatchdog(callId: callId, uuid: uuid)
            completion()
        }
    }
}

// MARK: - CXProviderDelegate
extension SungoVoIPManager: CXProviderDelegate {
    func providerDidReset(_ provider: CXProvider) {
        stopRingingWatchdog()
        SungoNativeWebRTCEngine.shared.endCall(notifyServer: false)
        activeCall = nil
    }

    func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        guard var tracked = activeCall, tracked.uuid == action.callUUID else {
            action.fail()
            return
        }
        stopRingingWatchdog()
        tracked.isAnswered = true
        activeCall = tracked

        SungoNativeWebRTCEngine.shared.configureAudioSessionForCall()
        SungoNativeWebRTCEngine.shared.answerIncomingCall(
            callId: tracked.callId,
            callType: tracked.callType,
            callerId: tracked.partnerId,
            channelId: tracked.channelId,
            callerName: tracked.partnerName,
            callerRole: tracked.partnerRole
        )
        action.fulfill()
    }

    func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
        guard let tracked = activeCall, tracked.uuid == action.callUUID else {
            action.fail()
            return
        }

        let update = CXCallUpdate()
        update.remoteHandle = action.handle
        update.localizedCallerName = tracked.partnerName
        update.hasVideo = false
        provider.reportCall(with: tracked.uuid, updated: update)
        provider.reportOutgoingCall(with: tracked.uuid, startedConnectingAt: Date())

        SungoNativeWebRTCEngine.shared.configureAudioSessionForCall()
        SungoNativeWebRTCEngine.shared.startOutgoingCall(
            callType: tracked.callType,
            recipientId: tracked.partnerId,
            channelId: tracked.channelId,
            partnerName: tracked.partnerName,
            partnerRole: tracked.partnerRole
        ) { [weak self] result in
            if case .failure = result {
                self?.provider.reportCall(with: tracked.uuid, endedAt: Date(), reason: .failed)
                self?.activeCall = nil
            }
        }
        action.fulfill()
    }

    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        stopRingingWatchdog()
        if let tracked = activeCall, tracked.uuid == action.callUUID {
            activeCall = nil
            if tracked.isIncoming && !tracked.isAnswered {
                SungoNativeWebRTCEngine.shared.rejectIncomingCall(callId: tracked.callId, callerId: tracked.partnerId)
            } else {
                SungoNativeWebRTCEngine.shared.endCall(notifyServer: true)
            }
        } else {
            SungoNativeWebRTCEngine.shared.endCall(notifyServer: true)
        }
        action.fulfill()
    }

    func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
        SungoNativeWebRTCEngine.shared.setMuted(action.isMuted)
        action.fulfill()
    }

    func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        SungoNativeWebRTCEngine.shared.didActivateAudioSession(audioSession)
    }

    func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
        SungoNativeWebRTCEngine.shared.didDeactivateAudioSession(audioSession)
    }
}
