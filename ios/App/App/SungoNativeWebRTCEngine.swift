import Foundation
import AVFoundation
import WebRTC

/// Native iOS WebRTC Audio Engine for SUNGO Workplace Voice Calling.
/// Talks directly to `/api/workplace/calls/*` + VPS `coturn` using JWT from `SungoSessionStore`,
/// so incoming/outgoing calls connect natively in <1s even when the screen is locked or WKWebView is closed.
final class SungoNativeWebRTCEngine: NSObject {
    static let shared = SungoNativeWebRTCEngine()

    struct CallContext {
        var callId: String
        let callType: String // "DIRECT" | "GROUP"
        let isCaller: Bool
        let partnerId: Int?
        let channelId: Int?
        let partnerName: String
        let partnerRole: String
    }

    private static let factory: RTCPeerConnectionFactory = {
        RTCInitializeSSL()
        return RTCPeerConnectionFactory()
    }()

    private let workQueue = DispatchQueue(label: "vn.sungo.erp.webrtc.engine")

    private var context: CallContext?
    private var peerConnection: RTCPeerConnection?
    private var localAudioTrack: RTCAudioTrack?
    private var hasRemoteDescription = false
    private var isSettingRemoteDescription = false
    private var isCallKitAudioActive = false
    private var pendingRemoteCandidates: [RTCIceCandidate] = []
    private var addedCandidateKeys: Set<String> = []
    private var pollTimer: DispatchSourceTimer?
    private var isEnding = false

    private(set) var callStatus: String = "IDLE" // IDLE | RINGING | CONNECTING | CONNECTED
    private(set) var isMuted: Bool = false
    private(set) var isSpeakerOn: Bool = false
    private(set) var connectedAt: Date?

    var onCallIdAssigned: ((String) -> Void)?
    var onCallConnected: ((String) -> Void)?
    var onRemoteEnded: ((String, String) -> Void)?
    var onStateChanged: (([String: Any]) -> Void)?

    private override init() {
        super.init()
        let rtcConfig = RTCAudioSessionConfiguration.webRTC()
        rtcConfig.category = AVAudioSession.Category.playAndRecord.rawValue
        rtcConfig.mode = AVAudioSession.Mode.voiceChat.rawValue
        rtcConfig.categoryOptions = [.allowBluetooth, .allowBluetoothA2DP]
        RTCAudioSessionConfiguration.setWebRTC(rtcConfig)
        RTCAudioSession.sharedInstance().useManualAudio = true
    }

    // MARK: - Audio Session Lifecycle (Driven by CallKit CXProviderDelegate)

    func configureAudioSessionForCall() {
        let rtcAudio = RTCAudioSession.sharedInstance()
        rtcAudio.lockForConfiguration()
        defer { rtcAudio.unlockForConfiguration() }
        do {
            try rtcAudio.setCategory(
                .playAndRecord,
                mode: .voiceChat,
                options: [.allowBluetooth, .allowBluetoothA2DP]
            )
        } catch {
            print("[SUNGO WebRTC] AudioSession category error: \(error.localizedDescription)")
        }
    }

    func didActivateAudioSession(_ audioSession: AVAudioSession) {
        isCallKitAudioActive = true
        let rtcAudio = RTCAudioSession.sharedInstance()
        rtcAudio.audioSessionDidActivate(audioSession)
        rtcAudio.lockForConfiguration()
        try? rtcAudio.setCategory(
            .playAndRecord,
            mode: .voiceChat,
            options: [.allowBluetooth, .allowBluetoothA2DP]
        )
        rtcAudio.unlockForConfiguration()
        rtcAudio.isAudioEnabled = true
        applySpeakerRouting(isSpeakerOn)
    }

    func didDeactivateAudioSession(_ audioSession: AVAudioSession) {
        isCallKitAudioActive = false
        let rtcAudio = RTCAudioSession.sharedInstance()
        rtcAudio.isAudioEnabled = false
        rtcAudio.audioSessionDidDeactivate(audioSession)
    }

    func setMuted(_ muted: Bool) {
        workQueue.async { [weak self] in
            guard let self = self else { return }
            self.isMuted = muted
            self.localAudioTrack?.isEnabled = !muted
            self.emitState()
        }
    }

    func setSpeaker(_ enabled: Bool) {
        workQueue.async { [weak self] in
            guard let self = self else { return }
            self.isSpeakerOn = enabled
            self.applySpeakerRouting(enabled)
            self.emitState()
        }
    }

    private func applySpeakerRouting(_ enabled: Bool) {
        let rtcAudio = RTCAudioSession.sharedInstance()
        rtcAudio.lockForConfiguration()
        defer { rtcAudio.unlockForConfiguration() }
        do {
            try rtcAudio.overrideOutputAudioPort(enabled ? .speaker : .none)
        } catch {
            print("[SUNGO WebRTC] Speaker route error: \(error.localizedDescription)")
        }
    }

    func currentStateDictionary() -> [String: Any] {
        guard let ctx = context, callStatus != "IDLE" else {
            return ["active": false, "status": "IDLE"]
        }
        return [
            "active": true,
            "call_id": ctx.callId,
            "call_type": ctx.callType,
            "is_caller": ctx.isCaller,
            "partner_id": ctx.partnerId as Any,
            "channel_id": ctx.channelId as Any,
            "partner_name": ctx.partnerName,
            "partner_role": ctx.partnerRole,
            "status": callStatus,
            "is_muted": isMuted,
            "is_speaker": isSpeakerOn,
            "connected_at_ms": connectedAt.map { Int($0.timeIntervalSince1970 * 1000) } as Any
        ]
    }

    // MARK: - Outgoing Call (Caller)

    func startOutgoingCall(
        callType: String,
        recipientId: Int?,
        channelId: Int?,
        partnerName: String,
        partnerRole: String,
        completion: @escaping (Result<String, Error>) -> Void
    ) {
        workQueue.async { [weak self] in
            guard let self = self else { return }
            self.teardownLocked(resetAudioRoute: false)

            guard let session = SungoSessionStore.shared.load() else {
                let err = NSError(domain: "SungoWebRTC", code: 401, userInfo: [NSLocalizedDescriptionKey: "Chưa đăng nhập SUNGO ERP"])
                DispatchQueue.main.async { completion(.failure(err)) }
                return
            }

            let isDirect = callType.uppercased() != "GROUP"
            var body: [String: Any] = ["call_type": isDirect ? "DIRECT" : "GROUP"]
            if isDirect, let rid = recipientId {
                body["recipient_id"] = rid
            } else if let cid = channelId {
                body["channel_id"] = cid
            }

            self.postJson(origin: session.origin, jwt: session.token, path: "/api/workplace/calls/initiate", body: body) { [weak self] result in
                guard let self = self else { return }
                self.workQueue.async {
                    switch result {
                    case .failure(let err):
                        self.teardownLocked()
                        DispatchQueue.main.async { completion(.failure(err)) }
                    case .success(let json):
                        guard let ok = json["success"] as? Bool, ok,
                              let callId = json["call_id"] as? String, !callId.isEmpty else {
                            let msg = (json["error"] as? String) ?? "Không thể khởi tạo cuộc gọi"
                            let err = NSError(domain: "SungoWebRTC", code: 500, userInfo: [NSLocalizedDescriptionKey: msg])
                            self.teardownLocked()
                            DispatchQueue.main.async { completion(.failure(err)) }
                            return
                        }

                        self.context = CallContext(
                            callId: callId,
                            callType: isDirect ? "DIRECT" : "GROUP",
                            isCaller: true,
                            partnerId: recipientId,
                            channelId: channelId,
                            partnerName: partnerName,
                            partnerRole: partnerRole
                        )
                        self.callStatus = "RINGING"
                        self.isEnding = false
                        self.emitState()

                        DispatchQueue.main.async {
                            self.onCallIdAssigned?(callId)
                            completion(.success(callId))
                        }

                        self.fetchIceServers(origin: session.origin, jwt: session.token) { iceServers in
                            self.workQueue.async {
                                guard self.context?.callId == callId, !self.isEnding else { return }
                                self.setupPeerConnectionLocked(iceServers: iceServers)
                                self.createAndSendOfferLocked(session: session)
                                self.startSignalingPollLocked(session: session)
                            }
                        }
                    }
                }
            }
        }
    }

    // MARK: - Incoming Call (Callee)

    func answerIncomingCall(
        callId: String,
        callType: String,
        callerId: Int?,
        channelId: Int?,
        callerName: String,
        callerRole: String
    ) {
        workQueue.async { [weak self] in
            guard let self = self else { return }
            self.teardownLocked(resetAudioRoute: false)

            guard let session = SungoSessionStore.shared.load() else {
                DispatchQueue.main.async {
                    self.onRemoteEnded?(callId, "UNAUTHORIZED")
                }
                return
            }

            self.context = CallContext(
                callId: callId,
                callType: callType.uppercased() == "GROUP" ? "GROUP" : "DIRECT",
                isCaller: false,
                partnerId: callerId,
                channelId: channelId,
                partnerName: callerName,
                partnerRole: callerRole
            )
            self.callStatus = "CONNECTING"
            self.isEnding = false
            self.emitState()

            var respondBody: [String: Any] = [
                "call_id": callId,
                "action": "ACCEPT"
            ]
            if let cid = callerId, cid > 0 {
                respondBody["caller_id"] = cid
            }
            self.postJson(origin: session.origin, jwt: session.token, path: "/api/workplace/calls/respond", body: respondBody) { _ in }

            self.fetchIceServers(origin: session.origin, jwt: session.token) { iceServers in
                self.workQueue.async {
                    guard self.context?.callId == callId, !self.isEnding else { return }
                    self.setupPeerConnectionLocked(iceServers: iceServers)
                    self.pollSignalingOnceLocked(session: session)
                    self.startSignalingPollLocked(session: session)
                }
            }
        }
    }

    func rejectIncomingCall(callId: String, callerId: Int?) {
        guard let session = SungoSessionStore.shared.load() else { return }
        var body: [String: Any] = ["call_id": callId, "action": "REJECT"]
        if let cid = callerId, cid > 0 {
            body["caller_id"] = cid
        }
        postJson(origin: session.origin, jwt: session.token, path: "/api/workplace/calls/respond", body: body) { _ in }
    }

    func endCall(notifyServer: Bool) {
        workQueue.async { [weak self] in
            guard let self = self else { return }
            guard !self.isEnding else { return }
            self.isEnding = true

            let ctx = self.context
            let durationSec = self.connectedAt.map { max(Int(Date().timeIntervalSince($0)), 0) } ?? 0

            if notifyServer, let ctx = ctx, !ctx.callId.isEmpty, let session = SungoSessionStore.shared.load() {
                var body: [String: Any] = [
                    "call_id": ctx.callId,
                    "duration_seconds": durationSec
                ]
                if let pid = ctx.partnerId, pid > 0 {
                    body["recipient_id"] = pid
                }
                if let cid = ctx.channelId, cid > 0 {
                    body["channel_id"] = cid
                }
                self.postJson(origin: session.origin, jwt: session.token, path: "/api/workplace/calls/end", body: body) { _ in }
            }

            self.teardownLocked()
            self.emitState()
        }
    }

    // MARK: - WebRTC PeerConnection Setup

    private func setupPeerConnectionLocked(iceServers: [RTCIceServer]) {
        let config = RTCConfiguration()
        config.iceServers = iceServers
        config.sdpSemantics = .unifiedPlan
        config.continualGatheringPolicy = .gatherContinually

        let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
        guard let pc = Self.factory.peerConnection(with: config, constraints: constraints, delegate: self) else {
            print("[SUNGO WebRTC] Failed to allocate RTCPeerConnection")
            return
        }
        self.peerConnection = pc

        let audioConstraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
        let audioSource = Self.factory.audioSource(with: audioConstraints)
        let audioTrack = Self.factory.audioTrack(with: audioSource, trackId: "ARDAMSa0")
        audioTrack.isEnabled = !self.isMuted
        self.localAudioTrack = audioTrack
        pc.add(audioTrack, streamIds: ["ARDAMS"])

        // If CallKit already activated AVAudioSession before PeerConnection finished allocating,
        // re-arm RTCAudioSession so VoiceProcessingIO starts recording & playout cleanly.
        if self.isCallKitAudioActive {
            DispatchQueue.main.async { [weak self] in
                guard let self = self, self.isCallKitAudioActive else { return }
                let rtcAudio = RTCAudioSession.sharedInstance()
                rtcAudio.isAudioEnabled = false
                rtcAudio.isAudioEnabled = true
                self.applySpeakerRouting(self.isSpeakerOn)
            }
        }
    }

    private func createAndSendOfferLocked(session: SungoSessionStore.ActiveSession) {
        guard let pc = peerConnection, let ctx = context else { return }
        let constraints = RTCMediaConstraints(
            mandatoryConstraints: [
                "OfferToReceiveAudio": "true",
                "OfferToReceiveVideo": "false"
            ],
            optionalConstraints: nil
        )
        pc.offer(for: constraints) { [weak self] sdp, error in
            guard let self = self, let sdp = sdp, error == nil else {
                print("[SUNGO WebRTC] createOffer error: \(error?.localizedDescription ?? "nil")")
                return
            }
            pc.setLocalDescription(sdp) { [weak self] setErr in
                guard let self = self, setErr == nil else { return }
                self.sendSignal(
                    session: session,
                    ctx: ctx,
                    signal: [
                        "type": "OFFER",
                        "sdp": ["type": "offer", "sdp": sdp.sdp]
                    ]
                )
            }
        }
    }

    private func applyRemoteOfferAndSendAnswerLocked(sdpString: String, session: SungoSessionStore.ActiveSession) {
        guard let pc = peerConnection, let ctx = context, !hasRemoteDescription, !isSettingRemoteDescription else { return }
        isSettingRemoteDescription = true
        let remoteSdp = RTCSessionDescription(type: .offer, sdp: sdpString)
        pc.setRemoteDescription(remoteSdp) { [weak self] err in
            guard let self = self else { return }
            self.workQueue.async {
                self.isSettingRemoteDescription = false
                if let err = err {
                    print("[SUNGO WebRTC] setRemoteDescription(offer) error: \(err.localizedDescription)")
                    return
                }
                self.hasRemoteDescription = true
                self.flushPendingCandidatesLocked()

                let constraints = RTCMediaConstraints(
                    mandatoryConstraints: [
                        "OfferToReceiveAudio": "true",
                        "OfferToReceiveVideo": "false"
                    ],
                    optionalConstraints: nil
                )
                pc.answer(for: constraints) { [weak self] answerSdp, ansErr in
                    guard let self = self, let answerSdp = answerSdp, ansErr == nil else { return }
                    pc.setLocalDescription(answerSdp) { [weak self] localErr in
                        guard let self = self, localErr == nil else { return }
                        self.sendSignal(
                            session: session,
                            ctx: ctx,
                            signal: [
                                "type": "ANSWER",
                                "sdp": ["type": "answer", "sdp": answerSdp.sdp]
                            ]
                        )
                    }
                }
            }
        }
    }

    private func applyRemoteAnswerLocked(sdpString: String) {
        guard let pc = peerConnection, !hasRemoteDescription, !isSettingRemoteDescription else { return }
        isSettingRemoteDescription = true
        let remoteSdp = RTCSessionDescription(type: .answer, sdp: sdpString)
        pc.setRemoteDescription(remoteSdp) { [weak self] err in
            guard let self = self else { return }
            self.workQueue.async {
                self.isSettingRemoteDescription = false
                if let err = err {
                    print("[SUNGO WebRTC] setRemoteDescription(answer) error: \(err.localizedDescription)")
                    return
                }
                self.hasRemoteDescription = true
                self.flushPendingCandidatesLocked()
            }
        }
    }

    private func ingestRemoteCandidatesLocked(_ rawCandidates: [[String: Any]]) {
        for item in rawCandidates {
            guard let candStr = item["candidate"] as? String, !candStr.isEmpty else { continue }
            let mid = (item["sdpMid"] as? String) ?? ""
            let mLineIndex: Int32
            if let num = item["sdpMLineIndex"] as? NSNumber {
                mLineIndex = num.int32Value
            } else {
                mLineIndex = 0
            }
            let dedupeKey = "\(mid)|\(mLineIndex)|\(candStr)"
            if addedCandidateKeys.contains(dedupeKey) { continue }
            addedCandidateKeys.insert(dedupeKey)

            let ice = RTCIceCandidate(sdp: candStr, sdpMLineIndex: mLineIndex, sdpMid: mid.isEmpty ? nil : mid)
            if hasRemoteDescription, let pc = peerConnection {
                pc.add(ice) { _ in }
            } else {
                pendingRemoteCandidates.append(ice)
            }
        }
    }

    private func flushPendingCandidatesLocked() {
        guard hasRemoteDescription, let pc = peerConnection, !pendingRemoteCandidates.isEmpty else { return }
        let queued = pendingRemoteCandidates
        pendingRemoteCandidates.removeAll()
        for ice in queued {
            pc.add(ice) { _ in }
        }
    }

    // MARK: - Signaling Poll & Watchdog

    private func startSignalingPollLocked(session: SungoSessionStore.ActiveSession) {
        pollTimer?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: workQueue)
        timer.schedule(deadline: .now() + .milliseconds(800), repeating: .milliseconds(1200))
        timer.setEventHandler { [weak self] in
            self?.pollSignalingOnceLocked(session: session)
        }
        timer.resume()
        pollTimer = timer
    }

    private func pollSignalingOnceLocked(session: SungoSessionStore.ActiveSession) {
        guard let ctx = context, !isEnding else { return }
        let callId = ctx.callId
        let encodedId = callId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? callId
        let path = "/api/workplace/calls/status?call_id=\(encodedId)&_=\(Int(Date().timeIntervalSince1970 * 1000))"

        getJson(origin: session.origin, jwt: session.token, path: path) { [weak self] result in
            guard let self = self else { return }
            self.workQueue.async {
                guard let currentCtx = self.context, currentCtx.callId == callId, !self.isEnding else { return }
                guard case .success(let json) = result else { return }

                if let callObj = json["call"] as? [String: Any],
                   let status = (callObj["status"] as? String)?.uppercased() {
                    if status == "ENDED" || status == "REJECTED" || status == "BUSY" {
                        self.isEnding = true
                        self.teardownLocked()
                        self.emitState()
                        DispatchQueue.main.async {
                            self.onRemoteEnded?(callId, status)
                        }
                        return
                    }
                    if status == "ACCEPTED", self.callStatus == "RINGING" {
                        self.callStatus = "CONNECTING"
                        self.emitState()
                    }
                }

                if let sig = json["signaling"] as? [String: Any] {
                    if currentCtx.isCaller {
                        if !self.hasRemoteDescription,
                           let ans = sig["answer"] as? [String: Any],
                           let ansSdp = ans["sdp"] as? String, !ansSdp.isEmpty {
                            self.applyRemoteAnswerLocked(sdpString: ansSdp)
                        }
                        if let cands = sig["calleeCandidates"] as? [[String: Any]], !cands.isEmpty {
                            self.ingestRemoteCandidatesLocked(cands)
                        }
                    } else {
                        if !self.hasRemoteDescription,
                           let off = sig["offer"] as? [String: Any],
                           let offSdp = off["sdp"] as? String, !offSdp.isEmpty {
                            self.applyRemoteOfferAndSendAnswerLocked(sdpString: offSdp, session: session)
                        }
                        if let cands = sig["callerCandidates"] as? [[String: Any]], !cands.isEmpty {
                            self.ingestRemoteCandidatesLocked(cands)
                        }
                    }
                }
            }
        }
    }

    private func teardownLocked(resetAudioRoute: Bool = true) {
        pollTimer?.cancel()
        pollTimer = nil

        if let pc = peerConnection {
            pc.close()
        }
        peerConnection = nil
        localAudioTrack = nil
        hasRemoteDescription = false
        isSettingRemoteDescription = false
        pendingRemoteCandidates.removeAll()
        addedCandidateKeys.removeAll()

        context = nil
        callStatus = "IDLE"
        isMuted = false
        isSpeakerOn = false
        connectedAt = nil
        if resetAudioRoute && !isCallKitAudioActive {
            applySpeakerRouting(false)
        }
    }

    private func emitState() {
        let snapshot = currentStateDictionary()
        DispatchQueue.main.async { [weak self] in
            self?.onStateChanged?(snapshot)
        }
    }

    // MARK: - HTTP Helpers

    private func fetchIceServers(origin: String, jwt: String, completion: @escaping ([RTCIceServer]) -> Void) {
        let fallback = [
            RTCIceServer(urlStrings: ["stun:app.sungo.vn:3478"]),
            RTCIceServer(urlStrings: ["stun:stun.l.google.com:19302"])
        ]
        let path = "/api/workplace/calls/ice-config?_=\(Int(Date().timeIntervalSince1970 * 1000))"
        getJson(origin: origin, jwt: jwt, path: path) { result in
            guard case .success(let json) = result,
                  let rawServers = json["iceServers"] as? [[String: Any]] else {
                completion(fallback)
                return
            }
            var parsed: [RTCIceServer] = []
            for entry in rawServers {
                var urls: [String] = []
                if let single = entry["urls"] as? String, !single.isEmpty {
                    urls = [single]
                } else if let list = entry["urls"] as? [String] {
                    urls = list.filter { !$0.isEmpty }
                }
                guard !urls.isEmpty else { continue }
                let user = entry["username"] as? String
                let cred = entry["credential"] as? String
                if let user = user, !user.isEmpty, let cred = cred, !cred.isEmpty {
                    parsed.append(RTCIceServer(urlStrings: urls, username: user, credential: cred))
                } else {
                    parsed.append(RTCIceServer(urlStrings: urls))
                }
            }
            completion(parsed.isEmpty ? fallback : parsed)
        }
    }

    private func sendSignal(session: SungoSessionStore.ActiveSession, ctx: CallContext, signal: [String: Any]) {
        var body: [String: Any] = [
            "call_id": ctx.callId,
            "signal": signal
        ]
        if ctx.callType == "DIRECT", let pid = ctx.partnerId, pid > 0 {
            body["recipient_id"] = pid
        } else if let cid = ctx.channelId, cid > 0 {
            body["channel_id"] = cid
        }
        postJson(origin: session.origin, jwt: session.token, path: "/api/workplace/calls/signal", body: body) { _ in }
    }

    private func getJson(origin: String, jwt: String, path: String, completion: @escaping (Result<[String: Any], Error>) -> Void) {
        guard let url = URL(string: "\(origin)\(path)") else {
            completion(.failure(NSError(domain: "SungoWebRTC", code: -1)))
            return
        }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
        req.httpMethod = "GET"
        req.setValue("Bearer \(jwt)", forHTTPHeaderField: "Authorization")
        req.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        URLSession.shared.dataTask(with: req) { data, _, err in
            if let err = err {
                completion(.failure(err))
                return
            }
            guard let data = data,
                  let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                completion(.failure(NSError(domain: "SungoWebRTC", code: -2)))
                return
            }
            completion(.success(obj))
        }.resume()
    }

    private func postJson(origin: String, jwt: String, path: String, body: [String: Any], completion: @escaping (Result<[String: Any], Error>) -> Void) {
        guard let url = URL(string: "\(origin)\(path)") else {
            completion(.failure(NSError(domain: "SungoWebRTC", code: -1)))
            return
        }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(jwt)", forHTTPHeaderField: "Authorization")
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        URLSession.shared.dataTask(with: req) { data, _, err in
            if let err = err {
                completion(.failure(err))
                return
            }
            guard let data = data,
                  let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                completion(.success([:]))
                return
            }
            completion(.success(obj))
        }.resume()
    }
}

// MARK: - RTCPeerConnectionDelegate
extension SungoNativeWebRTCEngine: RTCPeerConnectionDelegate {
    func peerConnection(_ peerConnection: RTCPeerConnection, didChange stateChanged: RTCSignalingState) {}

    func peerConnection(_ peerConnection: RTCPeerConnection, didAdd stream: RTCMediaStream) {
        for track in stream.audioTracks {
            track.isEnabled = true
        }
    }

    func peerConnection(_ peerConnection: RTCPeerConnection, didStartReceivingOn transceiver: RTCRtpTransceiver) {
        transceiver.receiver.track?.isEnabled = true
    }

    func peerConnection(_ peerConnection: RTCPeerConnection, didRemove stream: RTCMediaStream) {}

    func peerConnectionShouldNegotiate(_ peerConnection: RTCPeerConnection) {}

    func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceConnectionState) {
        workQueue.async { [weak self] in
            guard let self = self, let ctx = self.context, !self.isEnding else { return }
            switch newState {
            case .connected, .completed:
                if self.isCallKitAudioActive {
                    DispatchQueue.main.async { [weak self] in
                        guard let self = self, self.isCallKitAudioActive else { return }
                        RTCAudioSession.sharedInstance().isAudioEnabled = true
                        self.applySpeakerRouting(self.isSpeakerOn)
                    }
                }
                if self.callStatus != "CONNECTED" {
                    self.callStatus = "CONNECTED"
                    self.connectedAt = self.connectedAt ?? Date()
                    self.emitState()
                    let cid = ctx.callId
                    DispatchQueue.main.async {
                        self.onCallConnected?(cid)
                    }
                }
            case .failed:
                let cid = ctx.callId
                self.isEnding = true
                self.teardownLocked()
                self.emitState()
                DispatchQueue.main.async {
                    self.onRemoteEnded?(cid, "ICE_FAILED")
                }
            default:
                break
            }
        }
    }

    func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceGatheringState) {}

    func peerConnection(_ peerConnection: RTCPeerConnection, didGenerate candidate: RTCIceCandidate) {
        workQueue.async { [weak self] in
            guard let self = self,
                  let ctx = self.context,
                  !self.isEnding,
                  let session = SungoSessionStore.shared.load() else { return }
            self.sendSignal(
                session: session,
                ctx: ctx,
                signal: [
                    "candidate": [
                        "candidate": candidate.sdp,
                        "sdpMid": candidate.sdpMid ?? "",
                        "sdpMLineIndex": candidate.sdpMLineIndex
                    ]
                ]
            )
        }
    }

    func peerConnection(_ peerConnection: RTCPeerConnection, didRemove candidates: [RTCIceCandidate]) {}

    func peerConnection(_ peerConnection: RTCPeerConnection, didOpen dataChannel: RTCDataChannel) {}
}
