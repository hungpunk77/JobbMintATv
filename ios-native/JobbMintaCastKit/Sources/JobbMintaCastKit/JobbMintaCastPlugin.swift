import Foundation
import UIKit
import WebKit
import AVKit
import AVFoundation
import Capacitor
import GoogleCast

public enum JobbMintaCastBoot {
    public static func configureGoogleCast() {
        let run = {
            if !GCKCastContext.isSharedInstanceInitialized() {
                let criteria = GCKDiscoveryCriteria(applicationID: kGCKDefaultMediaReceiverApplicationID)
                let options = GCKCastOptions(discoveryCriteria: criteria)
                options.disableDiscoveryAutostart = false
                options.startDiscoveryAfterFirstTapOnCastButton = false
                options.physicalVolumeButtonsWillControlDeviceVolume = true
                GCKCastContext.setSharedInstanceWith(options)
            }
        }
        if Thread.isMainThread {
            run()
        } else {
            DispatchQueue.main.async(execute: run)
        }
    }
}

private final class WeakScriptMessageProxy: NSObject, WKScriptMessageHandler {
    private weak var target: WKScriptMessageHandler?

    init(_ target: WKScriptMessageHandler) {
        self.target = target
    }

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        target?.userContentController(userContentController, didReceive: message)
    }
}

private final class CastRequestTracker: NSObject, GCKRequestDelegate {
    private static var activeTrackers: [ObjectIdentifier: CastRequestTracker] = [:]
    private let completion: (Bool, Int) -> Void

    init(request: GCKRequest?, completion: @escaping (Bool, Int) -> Void) {
        self.completion = completion
        super.init()
        guard let req = request else {
            completion(false, -1)
            return
        }
        Self.activeTrackers[ObjectIdentifier(req)] = self
        req.delegate = self
    }

    func requestDidComplete(_ request: GCKRequest) {
        Self.activeTrackers.removeValue(forKey: ObjectIdentifier(request))
        completion(true, 0)
    }

    func request(_ request: GCKRequest, didFailWithError error: GCKError) {
        Self.activeTrackers.removeValue(forKey: ObjectIdentifier(request))
        completion(false, error.code)
    }

    func request(_ request: GCKRequest, didAbortWith abortReason: GCKRequestAbortReason) {
        Self.activeTrackers.removeValue(forKey: ObjectIdentifier(request))
        completion(false, Int(abortReason.rawValue))
    }
}

private final class HttpRedirectCollector: NSObject, URLSessionTaskDelegate {
    var collectedCookies: [String] = []
    private var redirectCount = 0
    private let originalHeaders: [String: String]

    init(originalHeaders: [String: String]) {
        self.originalHeaders = originalHeaders
    }

    static func extractCookies(from response: HTTPURLResponse, url: URL) -> [String] {
        var stringHeaders: [String: String] = [:]
        for (k, v) in response.allHeaderFields {
            stringHeaders[String(describing: k)] = String(describing: v)
        }
        let parsed = HTTPCookie.cookies(withResponseHeaderFields: stringHeaders, for: url)
        return parsed.map { "\($0.name)=\($0.value)" }
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        if let u = response.url ?? task.currentRequest?.url {
            collectedCookies.append(contentsOf: Self.extractCookies(from: response, url: u))
        }
        guard redirectCount < 5 else {
            completionHandler(nil)
            return
        }
        redirectCount += 1
        var mutable = request
        for (k, v) in originalHeaders {
            if mutable.value(forHTTPHeaderField: k) == nil && k.lowercased() != "host" {
                mutable.setValue(v, forHTTPHeaderField: k)
            }
        }
        completionHandler(mutable)
    }
}

@objc(JobbMintaCastPlugin)
public class JobbMintaCastPlugin: CAPPlugin,
    CAPBridgedPlugin,
    GCKSessionManagerListener,
    GCKRemoteMediaClientListener,
    WKScriptMessageHandler
{
    public let identifier = "JobbMintaCastPlugin"
    public let jsName = "JobbMintaCast"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "httpFetch", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "extractEmbedStream", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "discoverAndCast", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "castYouTube", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "extractAndCastEmbed", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "control", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "resetSession", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openExternalPlayer", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openExternalUrl", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "exitApp", returnType: CAPPluginReturnPromise),
    ]

    private let prefsKey = "jobbmintatv_cast_state_v1"

    private weak var observedClient: GCKRemoteMediaClient?
    private var sessionListenerRegistered = false

    private var lastUrl = ""
    private var lastTitle = "JobbMintATv"
    private var lastSubtitle = ""
    private var lastPosterUrl = ""
    private var lastMimeType = "video/mp4"
    private var lastDurationSeconds = 0
    private var lastKnownPositionSeconds = 0
    private var lastDeviceId = ""
    private var lastDeviceName = ""

    private var castActive = false
    private var explicitlyStopped = false
    private var reconnecting = false
    private var consecutiveAutoRetries = 0
    private var lastAutoRetryAtMs: Int64 = 0
    private var playingHealthySinceMs: Int64 = 0

    private var pendingFallbackWork: DispatchWorkItem?
    private var pendingReconnectWork: DispatchWorkItem?
    private var pendingSessionConnectWork: DispatchWorkItem?
    private var activeSessionConnectHandler: ((GCKCastSession?, Error?) -> Void)?

    // Hidden WebView state for external embed extraction
    private var hiddenWebView: WKWebView?
    private var embedPollerTimer: Timer?
    private var embedCompletion: ((String?, String?, String?) -> Void)?
    private var embedCompleted = false

    override public func load() {
        restoreCastSnapshot()
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            JobbMintaCastBoot.configureGoogleCast()
            let ctx = GCKCastContext.sharedInstance()
            if !self.sessionListenerRegistered {
                ctx.sessionManager.add(self)
                self.sessionListenerRegistered = true
            }
            if let existing = ctx.sessionManager.currentCastSession, existing.connectionState == .connected {
                self.attachRemoteMediaObserver(existing)
            }
            ctx.discoveryManager.startDiscovery()
        }
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    private func nowMs() -> Int64 {
        return Int64(Date().timeIntervalSince1970 * 1000.0)
    }

    private func topViewController() -> UIViewController? {
        if let vc = bridge?.viewController {
            var top = vc
            while let presented = top.presentedViewController {
                top = presented
            }
            return top
        }
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let root = scenes.flatMap { $0.windows }.first(where: { $0.isKeyWindow })?.rootViewController
        var top = root
        while let presented = top?.presentedViewController {
            top = presented
        }
        return top
    }

    private func keyWindow() -> UIWindow? {
        if let w = bridge?.viewController?.view.window {
            return w
        }
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return scenes.flatMap { $0.windows }.first(where: { $0.isKeyWindow }) ?? scenes.first?.windows.first
    }

    private func persistCastSnapshot() {
        let dict: [String: Any] = [
            "lastUrl": lastUrl,
            "lastTitle": lastTitle,
            "lastSubtitle": lastSubtitle,
            "lastPosterUrl": lastPosterUrl,
            "lastMimeType": lastMimeType,
            "lastDurationSeconds": lastDurationSeconds,
            "lastKnownPositionSeconds": lastKnownPositionSeconds,
            "lastDeviceId": lastDeviceId,
            "lastDeviceName": lastDeviceName,
            "castActive": castActive,
        ]
        UserDefaults.standard.set(dict, forKey: prefsKey)
    }

    private func restoreCastSnapshot() {
        guard let dict = UserDefaults.standard.dictionary(forKey: prefsKey) else { return }
        lastUrl = dict["lastUrl"] as? String ?? ""
        lastTitle = dict["lastTitle"] as? String ?? "JobbMintATv"
        lastSubtitle = dict["lastSubtitle"] as? String ?? ""
        lastPosterUrl = dict["lastPosterUrl"] as? String ?? ""
        lastMimeType = dict["lastMimeType"] as? String ?? "video/mp4"
        lastDurationSeconds = dict["lastDurationSeconds"] as? Int ?? 0
        lastKnownPositionSeconds = dict["lastKnownPositionSeconds"] as? Int ?? 0
        lastDeviceId = dict["lastDeviceId"] as? String ?? ""
        lastDeviceName = dict["lastDeviceName"] as? String ?? ""
        castActive = dict["castActive"] as? Bool ?? false
    }

    private func clearRecoveryTimers() {
        pendingFallbackWork?.cancel()
        pendingFallbackWork = nil
        pendingReconnectWork?.cancel()
        pendingReconnectWork = nil
    }

    private func attachRemoteMediaObserver(_ session: GCKCastSession?) {
        guard let session = session else { return }
        let client = session.remoteMediaClient
        if client === observedClient { return }
        detachRemoteMediaObserver()
        if let client = client {
            observedClient = client
            client.add(self)
        }
    }

    private func detachRemoteMediaObserver() {
        if let client = observedClient {
            client.remove(self)
            observedClient = nil
        }
    }

    private func resetStaleCastState() {
        clearRecoveryTimers()
        detachRemoteMediaObserver()
        guard GCKCastContext.isSharedInstanceInitialized() else { return }
        let ctx = GCKCastContext.sharedInstance()
        ctx.sessionManager.endSessionAndStopCasting(true)
        ctx.discoveryManager.startDiscovery()
    }

    // MARK: - GCKSessionManagerListener

    @objc(sessionManager:didStartSession:)
    public func sessionManager(_ sessionManager: GCKSessionManager, didStart session: GCKSession) {
        let castSession = session as? GCKCastSession
        attachRemoteMediaObserver(castSession)
        reconnecting = false
        if let handler = activeSessionConnectHandler {
            activeSessionConnectHandler = nil
            pendingSessionConnectWork?.cancel()
            pendingSessionConnectWork = nil
            if let castSession = castSession {
                handler(castSession, nil)
            } else {
                handler(nil, NSError(domain: "JobbMintaCast", code: -1, userInfo: [NSLocalizedDescriptionKey: "Érvénytelen Cast munkamenet."]))
            }
        }
    }

    @objc(sessionManager:didFailToStartSession:withError:)
    public func sessionManager(_ sessionManager: GCKSessionManager, didFailToStart session: GCKSession, withError error: Error) {
        if let handler = activeSessionConnectHandler {
            activeSessionConnectHandler = nil
            pendingSessionConnectWork?.cancel()
            pendingSessionConnectWork = nil
            handler(nil, error)
        }
    }

    @objc(sessionManager:didResumeSession:)
    public func sessionManager(_ sessionManager: GCKSessionManager, didResumeSession session: GCKSession) {
        let castSession = session as? GCKCastSession
        attachRemoteMediaObserver(castSession)
        if let handler = activeSessionConnectHandler {
            activeSessionConnectHandler = nil
            pendingSessionConnectWork?.cancel()
            pendingSessionConnectWork = nil
            if let castSession = castSession {
                handler(castSession, nil)
                return
            }
        }
        guard castActive, !explicitlyStopped, !lastUrl.isEmpty, let castSession = castSession else {
            reconnecting = false
            return
        }
        let client = castSession.remoteMediaClient
        let ps = client?.mediaStatus?.playerState ?? .idle
        if client == nil || client?.mediaStatus?.mediaInformation == nil || ps == .idle {
            let resumePos = max(0, lastKnownPositionSeconds - 3)
            reconnecting = true
            let devName = castSession.device.friendlyName ?? (!lastDeviceName.isEmpty ? lastDeviceName : "Chromecast / TV")
            loadRemoteMediaInternal(
                session: castSession,
                url: lastUrl,
                title: lastTitle,
                subtitle: lastSubtitle,
                posterUrl: lastPosterUrl,
                mimeType: lastMimeType,
                positionSeconds: resumePos,
                durationSeconds: lastDurationSeconds,
                deviceName: devName
            ) { [weak self] ok, _, _ in
                guard let self = self else { return }
                self.reconnecting = false
                if ok {
                    self.notifyListeners("castStatus", data: [
                        "connected": true,
                        "playerState": "PLAYING",
                        "reconnecting": false,
                        "lastKnownPositionSeconds": resumePos,
                    ])
                }
            }
        } else {
            reconnecting = false
        }
    }

    @objc(sessionManager:didSuspendSession:withReason:)
    public func sessionManager(_ sessionManager: GCKSessionManager, didSuspend session: GCKSession, with reason: GCKConnectionSuspendReason) {
        if castActive && !explicitlyStopped {
            reconnecting = true
            persistCastSnapshot()
        }
    }

    @objc(sessionManager:didEndSession:withError:)
    public func sessionManager(_ sessionManager: GCKSessionManager, didEnd session: GCKSession, withError error: Error?) {
        detachRemoteMediaObserver()
        if castActive && !explicitlyStopped && error != nil && !lastUrl.isEmpty {
            let resumePos = max(0, lastKnownPositionSeconds - 3)
            let now = nowMs()
            if consecutiveAutoRetries < 3 && (now - lastAutoRetryAtMs) > 4000 {
                consecutiveAutoRetries += 1
                lastAutoRetryAtMs = now
                reconnecting = true
                playingHealthySinceMs = 0
                persistCastSnapshot()
                notifyListeners("castRecoveryNeeded", data: [
                    "reason": "SESSION_ENDED",
                    "positionSeconds": resumePos,
                    "attempt": consecutiveAutoRetries,
                ])
                scheduleNativeReconnectAndReload(resumePos: resumePos)
            } else if consecutiveAutoRetries >= 3 {
                castActive = false
                reconnecting = false
                persistCastSnapshot()
                notifyListeners("castStatus", data: [
                    "connected": false,
                    "playerState": "IDLE",
                    "idleReason": "INTERRUPTED",
                    "lastKnownPositionSeconds": resumePos,
                    "recoveryExhausted": true,
                ])
            }
        } else {
            reconnecting = false
            if explicitlyStopped {
                castActive = false
                persistCastSnapshot()
            }
        }
    }

    // MARK: - GCKRemoteMediaClientListener

    @objc(remoteMediaClient:didUpdateMediaStatus:)
    public func remoteMediaClient(_ client: GCKRemoteMediaClient, didUpdate mediaStatus: GCKMediaStatus?) {
        guard let status = mediaStatus else { return }
        let ps = status.playerState
        if ps == .playing || ps == .paused || ps == .buffering {
            reconnecting = false
            let pos = Int(client.approximateStreamPosition())
            if pos > 0 {
                lastKnownPositionSeconds = pos
                persistCastSnapshot()
            }
            if ps == .playing {
                let now = nowMs()
                if playingHealthySinceMs == 0 {
                    playingHealthySinceMs = now
                } else if (now - playingHealthySinceMs) > 15000 {
                    consecutiveAutoRetries = 0
                }
            } else {
                playingHealthySinceMs = 0
            }
            return
        }

        if ps == .idle && castActive && !explicitlyStopped {
            playingHealthySinceMs = 0
            let idle = status.idleReason
            if idle == .finished {
                castActive = false
                reconnecting = false
                clearRecoveryTimers()
                if lastDurationSeconds > 0 {
                    lastKnownPositionSeconds = lastDurationSeconds
                }
                persistCastSnapshot()
                notifyListeners("castStatus", data: [
                    "connected": true,
                    "playerState": "IDLE",
                    "idleReason": "FINISHED",
                    "lastKnownPositionSeconds": lastKnownPositionSeconds,
                ])
            } else if idle == .cancelled {
                castActive = false
                reconnecting = false
                clearRecoveryTimers()
                persistCastSnapshot()
                notifyListeners("castStatus", data: [
                    "connected": true,
                    "playerState": "IDLE",
                    "idleReason": "CANCELED",
                    "lastKnownPositionSeconds": lastKnownPositionSeconds,
                ])
            } else if idle == .error || idle == .interrupted {
                let now = nowMs()
                if (now - lastAutoRetryAtMs) < 5000 { return }
                let resumePos = max(0, lastKnownPositionSeconds - 3)
                let reasonStr = (idle == .error) ? "ERROR" : "INTERRUPTED"

                if consecutiveAutoRetries < 3 && !lastUrl.isEmpty {
                    consecutiveAutoRetries += 1
                    lastAutoRetryAtMs = now
                    reconnecting = true
                    persistCastSnapshot()
                    notifyListeners("castRecoveryNeeded", data: [
                        "reason": reasonStr,
                        "positionSeconds": resumePos,
                        "attempt": consecutiveAutoRetries,
                    ])
                    scheduleNativeStreamFallback(resumePos: resumePos)
                } else {
                    castActive = false
                    reconnecting = false
                    persistCastSnapshot()
                    notifyListeners("castStatus", data: [
                        "connected": true,
                        "playerState": "IDLE",
                        "idleReason": reasonStr,
                        "lastKnownPositionSeconds": resumePos,
                        "recoveryExhausted": true,
                    ])
                }
            }
        }
    }

    private func scheduleNativeStreamFallback(resumePos: Int) {
        pendingFallbackWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self = self else { return }
            self.pendingFallbackWork = nil
            guard self.castActive, !self.explicitlyStopped, !self.lastUrl.isEmpty else {
                self.reconnecting = false
                return
            }
            let ctx = GCKCastContext.sharedInstance()
            if let session = ctx.sessionManager.currentCastSession,
               session.connectionState == .connected,
               session.remoteMediaClient != nil {
                let devName = session.device.friendlyName ?? (!self.lastDeviceName.isEmpty ? self.lastDeviceName : "Chromecast / TV")
                self.loadRemoteMediaInternal(
                    session: session,
                    url: self.lastUrl,
                    title: self.lastTitle,
                    subtitle: self.lastSubtitle,
                    posterUrl: self.lastPosterUrl,
                    mimeType: self.lastMimeType,
                    positionSeconds: resumePos,
                    durationSeconds: self.lastDurationSeconds,
                    deviceName: devName
                ) { [weak self] success, _, _ in
                    guard let self = self else { return }
                    self.reconnecting = false
                    if !success {
                        self.castActive = false
                        self.persistCastSnapshot()
                        self.notifyListeners("castStatus", data: [
                            "connected": true,
                            "playerState": "IDLE",
                            "idleReason": "ERROR",
                            "lastKnownPositionSeconds": resumePos,
                            "recoveryExhausted": true,
                        ])
                    }
                }
            } else {
                self.scheduleNativeReconnectAndReload(resumePos: resumePos)
            }
        }
        pendingFallbackWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 3.5, execute: work)
    }

    private func collectCastDevices() -> [GCKDevice] {
        guard GCKCastContext.isSharedInstanceInitialized() else { return [] }
        let dm = GCKCastContext.sharedInstance().discoveryManager
        var list: [GCKDevice] = []
        let count = dm.deviceCount
        for idx in 0..<count {
            let dev: GCKDevice? = dm.device(at: idx)
            if let dev = dev {
                list.append(dev)
            }
        }
        return list
    }

    private func findMatchingDevice(_ devices: [GCKDevice]) -> GCKDevice? {
        if !lastDeviceId.isEmpty, let match = devices.first(where: { $0.deviceID == lastDeviceId }) {
            return match
        }
        if !lastDeviceName.isEmpty, let match = devices.first(where: { $0.friendlyName == lastDeviceName }) {
            return match
        }
        return nil
    }

    private func scheduleNativeReconnectAndReload(resumePos: Int) {
        pendingReconnectWork?.cancel()
        attemptReconnectStep(attempt: 0, resumePos: resumePos)
    }

    private func attemptReconnectStep(attempt: Int, resumePos: Int) {
        guard castActive, !explicitlyStopped, !lastUrl.isEmpty else {
            reconnecting = false
            return
        }
        let ctx = GCKCastContext.sharedInstance()
        ctx.discoveryManager.startDiscovery()

        if let existing = ctx.sessionManager.currentCastSession,
           existing.connectionState == .connected,
           existing.remoteMediaClient != nil {
            let devName = existing.device.friendlyName ?? (!lastDeviceName.isEmpty ? lastDeviceName : "Chromecast / TV")
            loadRemoteMediaInternal(
                session: existing,
                url: lastUrl,
                title: lastTitle,
                subtitle: lastSubtitle,
                posterUrl: lastPosterUrl,
                mimeType: lastMimeType,
                positionSeconds: resumePos,
                durationSeconds: lastDurationSeconds,
                deviceName: devName
            ) { [weak self] _, _, _ in
                self?.reconnecting = false
            }
            return
        }

        if let target = findMatchingDevice(collectCastDevices()) {
            connectToDevice(target, timeoutSeconds: 10.0) { [weak self] session, _ in
                guard let self = self, let session = session else {
                    self?.reconnecting = false
                    self?.castActive = false
                    self?.persistCastSnapshot()
                    return
                }
                let devName = session.device.friendlyName ?? (!self.lastDeviceName.isEmpty ? self.lastDeviceName : "Chromecast / TV")
                self.loadRemoteMediaInternal(
                    session: session,
                    url: self.lastUrl,
                    title: self.lastTitle,
                    subtitle: self.lastSubtitle,
                    posterUrl: self.lastPosterUrl,
                    mimeType: self.lastMimeType,
                    positionSeconds: resumePos,
                    durationSeconds: self.lastDurationSeconds,
                    deviceName: devName
                ) { [weak self] _, _, _ in
                    self?.reconnecting = false
                }
            }
            return
        }

        if attempt < 8 {
            let work = DispatchWorkItem { [weak self] in
                self?.attemptReconnectStep(attempt: attempt + 1, resumePos: resumePos)
            }
            pendingReconnectWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5, execute: work)
        } else {
            reconnecting = false
            castActive = false
            persistCastSnapshot()
            notifyListeners("castStatus", data: [
                "connected": false,
                "playerState": "IDLE",
                "idleReason": "INTERRUPTED",
                "lastKnownPositionSeconds": resumePos,
                "recoveryExhausted": true,
            ])
        }
    }

    private func connectToDevice(
        _ device: GCKDevice,
        timeoutSeconds: TimeInterval = 12.0,
        completion: @escaping (GCKCastSession?, Error?) -> Void
    ) {
        let sm = GCKCastContext.sharedInstance().sessionManager
        pendingSessionConnectWork?.cancel()
        activeSessionConnectHandler = completion

        let timeoutWork = DispatchWorkItem { [weak self] in
            guard let self = self, let handler = self.activeSessionConnectHandler else { return }
            self.activeSessionConnectHandler = nil
            self.pendingSessionConnectWork = nil
            if let fallback = sm.currentCastSession, fallback.connectionState == .connected {
                handler(fallback, nil)
            } else {
                handler(nil, NSError(domain: "JobbMintaCast", code: -2, userInfo: [NSLocalizedDescriptionKey: "A TV nem válaszolt időben. Próbáld újra!"]))
            }
        }
        pendingSessionConnectWork = timeoutWork
        DispatchQueue.main.asyncAfter(deadline: .now() + timeoutSeconds, execute: timeoutWork)

        let started = sm.startSession(with: device)
        if !started {
            timeoutWork.cancel()
            pendingSessionConnectWork = nil
            activeSessionConnectHandler = nil
            completion(nil, NSError(domain: "JobbMintaCast", code: -3, userInfo: [NSLocalizedDescriptionKey: "Nem sikerült elindítani a TV-kapcsolatot."]))
        }
    }

    private func resolveCastSession(
        call: CAPPluginCall,
        forcePicker: Bool,
        onReady: @escaping (GCKCastSession) -> Void
    ) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            JobbMintaCastBoot.configureGoogleCast()
            let ctx = GCKCastContext.sharedInstance()
            ctx.discoveryManager.startDiscovery()

            if forcePicker {
                self.resetStaleCastState()
            } else if let existing = ctx.sessionManager.currentCastSession {
                if existing.connectionState == .connected && existing.remoteMediaClient != nil {
                    onReady(existing)
                    return
                }
                self.resetStaleCastState()
            }

            self.scanDevicesWithRetry(call: call, attempt: 0, onReady: onReady)
        }
    }

    private func scanDevicesWithRetry(
        call: CAPPluginCall,
        attempt: Int,
        onReady: @escaping (GCKCastSession) -> Void
    ) {
        let devices = collectCastDevices()
        if !devices.isEmpty {
            showDevicePickerDialog(call: call, devices: devices, onReady: onReady)
            return
        }
        if attempt >= 7 {
            call.resolve(["connected": false])
            return
        }
        if attempt == 0 || attempt == 3 {
            GCKCastContext.sharedInstance().discoveryManager.startDiscovery()
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in
            self?.scanDevicesWithRetry(call: call, attempt: attempt + 1, onReady: onReady)
        }
    }

    private func showDevicePickerDialog(
        call: CAPPluginCall,
        devices: [GCKDevice],
        onReady: @escaping (GCKCastSession) -> Void
    ) {
        guard let presenter = topViewController() else {
            call.reject("Nem sikerült megjeleníteni az eszközválasztót.")
            return
        }
        let alert = UIAlertController(
            title: "TV / Chromecast kiválasztása",
            message: nil,
            preferredStyle: .actionSheet
        )
        for device in devices {
            let label = device.friendlyName ?? device.modelName ?? "Chromecast"
            alert.addAction(UIAlertAction(title: label, style: .default) { [weak self] _ in
                self?.connectToDevice(device, timeoutSeconds: 12.0) { session, err in
                    if let session = session {
                        onReady(session)
                    } else {
                        self?.resetStaleCastState()
                        call.reject(err?.localizedDescription ?? "Nem sikerült csatlakozni a TV-hez.")
                    }
                }
            })
        }
        alert.addAction(UIAlertAction(title: "Mégse", style: .cancel) { _ in
            call.resolve(["connected": false])
        })
        if let pop = alert.popoverPresentationController {
            pop.sourceView = presenter.view
            pop.sourceRect = CGRect(
                x: presenter.view.bounds.midX,
                y: presenter.view.bounds.midY,
                width: 1,
                height: 1
            )
            pop.permittedArrowDirections = []
        }
        presenter.present(alert, animated: true)
    }

    private func resolveCastSessionSilent(
        call: CAPPluginCall,
        attempt: Int,
        onReady: @escaping (GCKCastSession) -> Void
    ) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            JobbMintaCastBoot.configureGoogleCast()
            let ctx = GCKCastContext.sharedInstance()
            ctx.discoveryManager.startDiscovery()

            if let existing = ctx.sessionManager.currentCastSession,
               existing.connectionState == .connected,
               existing.remoteMediaClient != nil {
                onReady(existing)
                return
            }

            if let target = self.findMatchingDevice(self.collectCastDevices()) {
                self.connectToDevice(target, timeoutSeconds: 10.0) { session, err in
                    if let session = session {
                        onReady(session)
                    } else {
                        call.reject(err?.localizedDescription ?? "Cast újracsatlakozási hiba.")
                    }
                }
                return
            }

            if attempt >= 8 {
                call.resolve(["connected": false])
                return
            }

            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
                self?.resolveCastSessionSilent(call: call, attempt: attempt + 1, onReady: onReady)
            }
        }
    }

    private func loadRemoteMedia(
        session: GCKCastSession,
        url: String,
        title: String,
        subtitle: String,
        posterUrl: String,
        mimeType: String,
        positionSeconds: Int,
        durationSeconds: Int,
        call: CAPPluginCall,
        preserveSessionOnFailure: Bool = false
    ) {
        let deviceName = session.device.friendlyName ?? "Chromecast / TV"
        loadRemoteMediaInternal(
            session: session,
            url: url,
            title: title,
            subtitle: subtitle,
            posterUrl: posterUrl,
            mimeType: mimeType,
            positionSeconds: positionSeconds,
            durationSeconds: durationSeconds,
            deviceName: deviceName
        ) { [weak self] success, statusCode, resolvedName in
            if success {
                call.resolve([
                    "connected": true,
                    "deviceName": resolvedName,
                ])
            } else {
                if !preserveSessionOnFailure && session.connectionState != .connected {
                    self?.resetStaleCastState()
                }
                call.reject("A TV nem tudta elindítani a videót (\(statusCode)). Próbálj másik minőséget!")
            }
        }
    }

    private func loadRemoteMediaInternal(
        session: GCKCastSession,
        url: String,
        title: String,
        subtitle: String,
        posterUrl: String,
        mimeType: String,
        positionSeconds: Int,
        durationSeconds: Int,
        deviceName: String,
        completion: @escaping (Bool, Int, String) -> Void
    ) {
        guard let remoteClient = session.remoteMediaClient, let contentURL = URL(string: url) else {
            completion(false, -1, deviceName)
            return
        }

        clearRecoveryTimers()
        lastUrl = url
        lastTitle = title.isEmpty ? "JobbMintATv" : title
        lastSubtitle = subtitle
        lastPosterUrl = posterUrl
        lastMimeType = mimeType.isEmpty ? "video/mp4" : mimeType
        lastDurationSeconds = max(0, durationSeconds)
        lastKnownPositionSeconds = max(0, positionSeconds)
        lastDeviceName = deviceName.isEmpty ? "Chromecast / TV" : deviceName
        lastDeviceId = session.device.deviceID

        castActive = true
        explicitlyStopped = false
        reconnecting = false
        playingHealthySinceMs = 0
        persistCastSnapshot()
        attachRemoteMediaObserver(session)

        let metadata = GCKMediaMetadata(metadataType: .movie)
        metadata.setString(lastTitle, forKey: kGCKMetadataKeyTitle)
        if !lastSubtitle.isEmpty {
            metadata.setString(lastSubtitle, forKey: kGCKMetadataKeySubtitle)
        }
        if !lastPosterUrl.isEmpty, let poster = URL(string: lastPosterUrl) {
            metadata.addImage(GCKImage(url: poster, width: 480, height: 720))
        }

        let builder = GCKMediaInformationBuilder(contentURL: contentURL)
        builder.streamType = .buffered
        builder.contentType = lastMimeType
        builder.metadata = metadata

        let lowerMime = lastMimeType.lowercased()
        let lowerUrl = lastUrl.lowercased()
        if lowerMime.contains("mpegurl") || lowerUrl.contains(".m3u8") {
            builder.hlsSegmentFormat = .TS
            builder.hlsVideoSegmentFormat = .MPEG2_TS
        }
        if durationSeconds > 0 {
            builder.streamDuration = TimeInterval(durationSeconds)
        }

        let mediaInfo: GCKMediaInformation? = builder.build()
        let loadBuilder = GCKMediaLoadRequestDataBuilder()
        loadBuilder.mediaInformation = mediaInfo
        loadBuilder.autoplay = true
        loadBuilder.startTime = TimeInterval(max(0, positionSeconds))

        let request: GCKRequest? = remoteClient.loadMedia(with: loadBuilder.build())
        _ = CastRequestTracker(request: request) { [weak self] success, code in
            completion(success, code, self?.lastDeviceName ?? deviceName)
        }
    }

    // MARK: - Plugin Methods

    @objc func resetSession(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.explicitlyStopped = true
            self.castActive = false
            self.reconnecting = false
            self.consecutiveAutoRetries = 0
            self.persistCastSnapshot()
            self.resetStaleCastState()
            call.resolve()
        }
    }

    @objc func discoverAndCast(_ call: CAPPluginCall) {
        let url = call.getString("url") ?? ""
        let title = call.getString("title") ?? "JobbMintATv"
        let subtitle = call.getString("subtitle") ?? ""
        let posterUrl = call.getString("posterUrl") ?? ""
        let mimeType = call.getString("mimeType") ?? "video/mp4"
        let positionSeconds = call.getInt("positionSeconds") ?? 0
        let durationSeconds = call.getInt("durationSeconds") ?? 0
        let forcePicker = call.getBool("forcePicker") ?? false
        let isAutoRetry = call.getBool("isAutoRetry") ?? false

        guard !url.isEmpty else {
            call.reject("Hiányzó videó URL.")
            return
        }

        DispatchQueue.main.async { [weak self] in
            self?.clearRecoveryTimers()
        }
        if !isAutoRetry {
            consecutiveAutoRetries = 0
        }

        if isAutoRetry && !forcePicker {
            resolveCastSessionSilent(call: call, attempt: 0) { [weak self] session in
                self?.loadRemoteMedia(
                    session: session,
                    url: url,
                    title: title,
                    subtitle: subtitle,
                    posterUrl: posterUrl,
                    mimeType: mimeType,
                    positionSeconds: positionSeconds,
                    durationSeconds: durationSeconds,
                    call: call,
                    preserveSessionOnFailure: true
                )
            }
            return
        }

        resolveCastSession(call: call, forcePicker: forcePicker) { [weak self] session in
            self?.loadRemoteMedia(
                session: session,
                url: url,
                title: title,
                subtitle: subtitle,
                posterUrl: posterUrl,
                mimeType: mimeType,
                positionSeconds: positionSeconds,
                durationSeconds: durationSeconds,
                call: call
            )
        }
    }

    @objc func castYouTube(_ call: CAPPluginCall) {
        let videoId = call.getString("videoId") ?? ""
        let title = call.getString("title") ?? "JobbMintATv"
        let subtitle = call.getString("subtitle") ?? ""
        let posterUrl = call.getString("posterUrl") ?? ""
        let positionSeconds = call.getInt("positionSeconds") ?? 0
        let durationSeconds = call.getInt("durationSeconds") ?? 0
        let forcePicker = call.getBool("forcePicker") ?? false

        guard !videoId.isEmpty else {
            call.reject("Hiányzó YouTube videó azonosító.")
            return
        }

        resolveCastSession(call: call, forcePicker: forcePicker) { [weak self] session in
            guard let self = self else { return }
            let netAddr: GCKNetworkAddress? = session.device.networkAddress
            let deviceHost = netAddr?.ipAddress
            let deviceName = session.device.friendlyName ?? "Chromecast / TV"

            let launchDialFallback = {
                DispatchQueue.main.async {
                    self.resetStaleCastState()
                    guard let host = deviceHost, !host.isEmpty else {
                        call.reject("A YouTube videó közvetlen adatfolyama nem érhető el, és a TV IP-címe sem található.")
                        return
                    }
                    DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + 0.38) {
                        self.launchYouTubeDial(host: host, videoId: videoId, positionSeconds: positionSeconds) { dialOk in
                            DispatchQueue.main.async {
                                if dialOk {
                                    call.resolve([
                                        "connected": true,
                                        "dialLaunched": true,
                                        "deviceName": deviceName,
                                    ])
                                } else {
                                    call.reject("Nem sikerült elindítani a YouTube lejátszást a TV-n.")
                                }
                            }
                        }
                    }
                }
            }

            DispatchQueue.global(qos: .userInitiated).async {
                self.fetchYoutubeDirectMp4(videoId: videoId) { directMp4 in
                    if let mp4 = directMp4, !mp4.isEmpty {
                        DispatchQueue.main.async {
                            self.loadRemoteMediaInternal(
                                session: session,
                                url: mp4,
                                title: title,
                                subtitle: subtitle,
                                posterUrl: posterUrl,
                                mimeType: "video/mp4",
                                positionSeconds: positionSeconds,
                                durationSeconds: durationSeconds,
                                deviceName: deviceName
                            ) { success, statusCode, resolvedDevice in
                                if success {
                                    call.resolve([
                                        "connected": true,
                                        "dialLaunched": false,
                                        "deviceName": resolvedDevice,
                                    ])
                                } else if deviceHost != nil && !(deviceHost?.isEmpty ?? true) {
                                    launchDialFallback()
                                } else {
                                    self.resetStaleCastState()
                                    call.reject("A TV nem tudta lejátszani a YouTube videót (\(statusCode)).")
                                }
                            }
                        }
                    } else {
                        launchDialFallback()
                    }
                }
            }
        }
    }

    @objc func control(_ call: CAPPluginCall) {
        let action = call.getString("action") ?? ""
        let pos = call.getInt("positionSeconds") ?? 0
        let volume = call.getDouble("volume")
        let muted = call.getBool("muted")

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            if action == "stop" {
                self.explicitlyStopped = true
                self.castActive = false
                self.reconnecting = false
                self.consecutiveAutoRetries = 0
                self.persistCastSnapshot()
                self.resetStaleCastState()
                call.resolve()
                return
            }

            guard GCKCastContext.isSharedInstanceInitialized(),
                  let session = GCKCastContext.sharedInstance().sessionManager.currentCastSession else {
                call.resolve()
                return
            }

            if action == "volume", let vol = volume {
                let clamped = Float(max(0.0, min(1.0, vol)))
                let _ = session.setDeviceVolume(clamped)
            } else if action == "mute", let isMuted = muted {
                let _ = session.setDeviceMuted(isMuted)
            } else if let client = session.remoteMediaClient {
                if action == "play" {
                    let _ = client.play()
                } else if action == "pause" {
                    let _ = client.pause()
                } else if action == "seek" {
                    self.lastKnownPositionSeconds = max(0, pos)
                    self.persistCastSnapshot()
                    let seekOptions = GCKMediaSeekOptions()
                    seekOptions.interval = TimeInterval(max(0, pos))
                    seekOptions.resumeState = .play
                    let _ = client.seek(with: seekOptions)
                }
            }
            call.resolve()
        }
    }

    @objc func getStatus(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            var res: [String: Any] = [
                "reconnecting": self.reconnecting,
                "lastKnownPositionSeconds": self.lastKnownPositionSeconds,
            ]
            if !self.lastTitle.isEmpty {
                res["mediaTitle"] = self.lastTitle
            }

            guard GCKCastContext.isSharedInstanceInitialized(),
                  let session = GCKCastContext.sharedInstance().sessionManager.currentCastSession,
                  session.connectionState == .connected else {
                res["connected"] = false
                res["idleReason"] = (self.castActive && !self.explicitlyStopped) ? "INTERRUPTED" : "NONE"
                call.resolve(res)
                return
            }

            self.attachRemoteMediaObserver(session)
            res["connected"] = true
            res["deviceName"] = session.device.friendlyName ?? "Chromecast / TV"
            res["volume"] = Double(session.currentDeviceVolume)
            res["muted"] = session.currentDeviceMuted

            if let client = session.remoteMediaClient {
                let status = client.mediaStatus
                let ps = status?.playerState ?? .idle
                var stateStr = "IDLE"
                if ps == .playing { stateStr = "PLAYING" }
                else if ps == .paused { stateStr = "PAUSED" }
                else if ps == .buffering || ps == .loading { stateStr = "BUFFERING" }
                res["playerState"] = stateStr

                let idle = status?.idleReason ?? .none
                var idleStr = "NONE"
                if idle == .finished { idleStr = "FINISHED" }
                else if idle == .cancelled { idleStr = "CANCELED" }
                else if idle == .interrupted { idleStr = "INTERRUPTED" }
                else if idle == .error { idleStr = "ERROR" }
                res["idleReason"] = idleStr

                let approxPos = Int(client.approximateStreamPosition())
                if ps != .idle && approxPos > 0 {
                    self.lastKnownPositionSeconds = approxPos
                    res["currentTime"] = approxPos
                    res["lastKnownPositionSeconds"] = approxPos
                } else {
                    res["currentTime"] = self.lastKnownPositionSeconds
                }

                if let streamDur = status?.mediaInformation?.streamDuration, streamDur > 0 && !streamDur.isInfinite {
                    let dur = Int(streamDur)
                    self.lastDurationSeconds = dur
                    res["duration"] = dur
                } else if self.lastDurationSeconds > 0 {
                    res["duration"] = self.lastDurationSeconds
                }
            } else {
                res["playerState"] = "IDLE"
                res["idleReason"] = "NONE"
                res["currentTime"] = self.lastKnownPositionSeconds
                if self.lastDurationSeconds > 0 {
                    res["duration"] = self.lastDurationSeconds
                }
            }

            call.resolve(res)
        }
    }

    @objc func openExternalPlayer(_ call: CAPPluginCall) {
        let rawUrl = call.getString("url") ?? ""
        guard let url = URL(string: rawUrl) else {
            call.reject("Érvénytelen videó URL.")
            return
        }

        DispatchQueue.main.async { [weak self] in
            guard let presenter = self?.topViewController() else {
                call.reject("Nem sikerült megnyitni a natív iOS lejátszót.")
                return
            }
            try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback, options: [])
            try? AVAudioSession.sharedInstance().setActive(true)

            let player = AVPlayer(url: url)
            player.allowsExternalPlayback = true
            let vc = AVPlayerViewController()
            vc.player = player
            vc.allowsPictureInPicturePlayback = true
            presenter.present(vc, animated: true) {
                player.play()
            }
            call.resolve()
        }
    }

    @objc func openExternalUrl(_ call: CAPPluginCall) {
        let rawUrl = call.getString("url") ?? ""
        guard (rawUrl.hasPrefix("http://") || rawUrl.hasPrefix("https://")),
              let url = URL(string: rawUrl) else {
            call.reject("Érvénytelen URL.")
            return
        }

        DispatchQueue.main.async {
            UIApplication.shared.open(url, options: [:]) { success in
                if success {
                    call.resolve()
                } else {
                    call.reject("Nem sikerült megnyitni a hivatkozást.")
                }
            }
        }
    }

    @objc func exitApp(_ call: CAPPluginCall) {
        call.resolve()
    }

    // MARK: - Native HTTP Fetch

    @objc func httpFetch(_ call: CAPPluginCall) {
        let rawUrl = call.getString("url") ?? ""
        let method = (call.getString("method") ?? "GET").uppercased() == "POST" ? "POST" : "GET"
        let reqBody = call.getString("body")
        let headersObj = call.getObject("headers") ?? [:]
        let timeoutMs = call.getInt("timeoutMs") ?? 12000

        guard (rawUrl.hasPrefix("http://") || rawUrl.hasPrefix("https://")),
              let url = URL(string: rawUrl) else {
            call.reject("Érvénytelen HTTP URL.")
            return
        }

        var reqHeaders: [String: String] = [:]
        for (k, v) in headersObj {
            if let str = v as? String, !str.isEmpty {
                reqHeaders[k] = str
            }
        }

        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = TimeInterval(max(3, timeoutMs / 1000))
        request.httpShouldHandleCookies = false
        for (k, v) in reqHeaders {
            request.setValue(v, forHTTPHeaderField: k)
        }
        if method == "POST", let body = reqBody {
            request.httpBody = body.data(using: .utf8)
        }

        let collector = HttpRedirectCollector(originalHeaders: reqHeaders)
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.timeoutIntervalForRequest = TimeInterval(max(3, timeoutMs / 1000))
        config.timeoutIntervalForResource = TimeInterval(max(5, timeoutMs / 1000 + 5))

        let session = URLSession(configuration: config, delegate: collector, delegateQueue: nil)
        let task = session.dataTask(with: request) { data, response, error in
            defer { session.finishTasksAndInvalidate() }
            if let error = error {
                call.reject("Hálózati hiba: \(error.localizedDescription)")
                return
            }
            guard let httpResp = response as? HTTPURLResponse else {
                call.reject("Érvénytelen HTTP válasz.")
                return
            }

            let finalUrl = httpResp.url ?? url
            var allCookies = collector.collectedCookies
            allCookies.append(contentsOf: HttpRedirectCollector.extractCookies(from: httpResp, url: finalUrl))

            var contentType = ""
            var videaXs = ""
            for (k, v) in httpResp.allHeaderFields {
                let low = String(describing: k).lowercased()
                if low == "content-type" {
                    contentType = String(describing: v)
                } else if low == "x-videa-xs" {
                    videaXs = String(describing: v)
                }
            }

            let status = httpResp.statusCode
            let b64 = (data ?? Data()).base64EncodedString()

            call.resolve([
                "status": status,
                "ok": status >= 200 && status < 300,
                "contentType": contentType,
                "videaXs": videaXs,
                "bodyBase64": b64,
                "setCookies": allCookies,
                "finalUrl": finalUrl.absoluteString,
            ])
        }
        task.resume()
    }

    // MARK: - Embed Stream Extraction (VK + Hidden WKWebView)

    @objc func extractEmbedStream(_ call: CAPPluginCall) {
        let embedUrl = call.getString("embedUrl") ?? ""
        guard !embedUrl.isEmpty else {
            call.reject("Hiányzó beágyazási link.")
            return
        }
        extractStreamViaHiddenWebView(embedUrl: embedUrl) { streamUrl, mimeType, errMsg in
            if let streamUrl = streamUrl, let mimeType = mimeType {
                call.resolve([
                    "url": streamUrl,
                    "mimeType": mimeType,
                ])
            } else {
                call.reject(errMsg ?? "Nem sikerült közvetlen videófolyamot kinyerni.")
            }
        }
    }

    @objc func extractAndCastEmbed(_ call: CAPPluginCall) {
        let embedUrl = call.getString("embedUrl") ?? ""
        let title = call.getString("title") ?? "JobbMintATv"
        let subtitle = call.getString("subtitle") ?? ""
        let posterUrl = call.getString("posterUrl") ?? ""
        let positionSeconds = call.getInt("positionSeconds") ?? 0
        let durationSeconds = call.getInt("durationSeconds") ?? 0
        let forcePicker = call.getBool("forcePicker") ?? false

        guard !embedUrl.isEmpty else {
            call.reject("Hiányzó beágyazási link.")
            return
        }

        resolveCastSession(call: call, forcePicker: forcePicker) { [weak self] session in
            self?.extractStreamViaHiddenWebView(embedUrl: embedUrl) { streamUrl, mimeType, errMsg in
                if let streamUrl = streamUrl, let mimeType = mimeType {
                    self?.loadRemoteMedia(
                        session: session,
                        url: streamUrl,
                        title: title,
                        subtitle: subtitle,
                        posterUrl: posterUrl,
                        mimeType: mimeType,
                        positionSeconds: positionSeconds,
                        durationSeconds: durationSeconds,
                        call: call
                    )
                } else {
                    self?.resetStaleCastState()
                    call.reject(errMsg ?? "Nem sikerült közvetlen videófolyamot kinyerni.")
                }
            }
        }
    }

    private func classifyMediaStreamUrl(_ rawUrl: String) -> String? {
        guard rawUrl.hasPrefix("http") else { return nil }
        let lower = rawUrl.lowercased()
        let blocked = [
            "doubleclick", "googlesyndication", "googleadservices", "analytics",
            "thumb", "preview", "sprite", "test-videos.co.uk", "bigbuckbunny",
            "/av1/", "iframes-", "/iframes", "storyboard", "trickplay",
            "preroll", "vast", "vpaid", ".ads.", "/ads/",
        ]
        if blocked.contains(where: { lower.contains($0) }) { return nil }
        let pathPart = lower.components(separatedBy: "?").first ?? lower
        let ignoredExts = [".ts", ".m4s", ".vtt", ".jpg", ".png", ".webp", ".css", ".js"]
        if ignoredExts.contains(where: { pathPart.hasSuffix($0) }) { return nil }
        if pathPart.hasSuffix(".m3u8") || lower.contains(".m3u8?") || lower.contains("master.m3u8") {
            return "application/x-mpegURL"
        }
        if pathPart.hasSuffix(".mp4") || lower.contains(".mp4?") {
            return "video/mp4"
        }
        return nil
    }

    private func cleanupHiddenWebView() {
        embedPollerTimer?.invalidate()
        embedPollerTimer = nil
        if let wv = hiddenWebView {
            wv.stopLoading()
            wv.configuration.userContentController.removeScriptMessageHandler(forName: "jmtvStreamProbe")
            wv.removeFromSuperview()
            hiddenWebView = nil
        }
    }

    private func finishEmbedExtraction(streamUrl: String?, mimeType: String?, error: String?) {
        guard !embedCompleted else { return }
        embedCompleted = true
        let completion = embedCompletion
        embedCompletion = nil
        DispatchQueue.main.async { [weak self] in
            self?.cleanupHiddenWebView()
            completion?(streamUrl, mimeType, error)
        }
    }

    public func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        guard message.name == "jmtvStreamProbe",
              !embedCompleted,
              let candidate = message.body as? String,
              let mime = classifyMediaStreamUrl(candidate) else {
            return
        }
        finishEmbedExtraction(streamUrl: candidate, mimeType: mime, error: nil)
    }

    private func extractStreamViaHiddenWebView(
        embedUrl: String,
        completion: @escaping (String?, String?, String?) -> Void
    ) {
        if isVkEmbedUrl(embedUrl) {
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                if let res = self?.extractVkStreamFromEmbed(embedUrl) {
                    DispatchQueue.main.async {
                        completion(res.0, res.1, nil)
                    }
                } else {
                    DispatchQueue.main.async {
                        completion(nil, nil, "Nem sikerült közvetlen videófolyamot kinyerni a VK lejátszóból.")
                    }
                }
            }
            return
        }

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.cleanupHiddenWebView()
            self.embedCompleted = false
            self.embedCompletion = completion

            let hookJs = """
            (function() {
              function report(u) {
                try {
                  if (typeof u === 'string' && u.indexOf('http') === 0 && window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.jmtvStreamProbe) {
                    window.webkit.messageHandlers.jmtvStreamProbe.postMessage(u);
                  }
                } catch (e) {}
              }
              if (window.fetch) {
                var origFetch = window.fetch;
                window.fetch = function(input) {
                  try { report(typeof input === 'string' ? input : (input && input.url)); } catch (e) {}
                  return origFetch.apply(this, arguments);
                };
              }
              var origOpen = XMLHttpRequest.prototype.open;
              XMLHttpRequest.prototype.open = function(method, url) {
                try { report(String(url)); } catch (e) {}
                return origOpen.apply(this, arguments);
              };
            })();
            """

            let ucc = WKUserContentController()
            ucc.addUserScript(WKUserScript(source: hookJs, injectionTime: .atDocumentStart, forMainFrameOnly: false))
            ucc.add(WeakScriptMessageProxy(self), name: "jmtvStreamProbe")

            let cfg = WKWebViewConfiguration()
            cfg.userContentController = ucc
            cfg.allowsInlineMediaPlayback = true
            cfg.mediaTypesRequiringUserActionForPlayback = []

            let wv = WKWebView(frame: CGRect(x: 0, y: 0, width: 1, height: 1), configuration: cfg)
            wv.alpha = 0.01
            wv.isUserInteractionEnabled = false
            wv.customUserAgent = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
            self.hiddenWebView = wv

            if let win = self.keyWindow() {
                win.addSubview(wv)
            }

            if let targetUrl = URL(string: embedUrl) {
                var req = URLRequest(url: targetUrl)
                req.setValue("https://jobbmintatv.pro/", forHTTPHeaderField: "Referer")
                wv.load(req)
            } else {
                self.finishEmbedExtraction(streamUrl: nil, mimeType: nil, error: "Érvénytelen beágyazási URL.")
                return
            }

            var ticks = 0
            self.embedPollerTimer = Timer.scheduledTimer(withTimeInterval: 0.85, repeats: true) { [weak self] timer in
                guard let self = self, !self.embedCompleted, let wv = self.hiddenWebView else {
                    timer.invalidate()
                    return
                }
                ticks += 1
                if ticks > 22 {
                    timer.invalidate()
                    self.finishEmbedExtraction(streamUrl: nil, mimeType: nil, error: "Nem sikerült közvetlen videófolyamot kinyerni a külső lejátszóból.")
                    return
                }

                let clickJs = ticks >= 3
                    ? "var els=document.querySelectorAll('.vjs-big-play-button,.jw-icon-display,.plyr__control--overlaid,.voe-play');for(var i=0;i<Math.min(els.length,3);i++){try{els[i].click();}catch(e){}}"
                    : ""

                let probeJs = """
                (function(){
                  try {
                    var scripts=document.querySelectorAll('script[type="application/json"]');
                    for(var s=0;s<scripts.length;s++){
                      try{
                        var arr=JSON.parse(scripts[s].textContent||'');
                        if(Array.isArray(arr)&&typeof arr[0]==='string'&&arr[0].length>20){
                          var rot=arr[0].replace(/[a-zA-Z]/g,function(c){return String.fromCharCode((c<='Z'?90:122)>=(c=c.charCodeAt(0)+13)?c:c-26);});
                          var clean=rot.replace(/@\\$|\\^\\^|~@|#&|!!|\\*~|%\\?|_~/g,'_').replace(/_/g,'');
                          var b1=atob(clean);
                          var sh='';
                          for(var k=0;k<b1.length;k++) sh+=String.fromCharCode((b1.charCodeAt(k)-3+256)%256);
                          var rawJson=atob(sh.split('').reverse().join(''));
                          var utf8Json; try{utf8Json=decodeURIComponent(escape(rawJson));}catch(ue){utf8Json=rawJson;}
                          var d=JSON.parse(utf8Json);
                          if(d&&Array.isArray(d.fallback)){
                            for(var f=0;f<d.fallback.length;f++){
                              if(d.fallback[f]&&d.fallback[f].file&&d.fallback[f].file.indexOf('http')===0) return d.fallback[f].file;
                            }
                          }
                          if(d&&d.direct_access_url&&d.direct_access_url.indexOf('http')===0) return d.direct_access_url;
                          if(d&&d.source&&d.source.indexOf('http')===0) return d.source;
                        }
                      }catch(je){}
                    }
                    var v=document.querySelector('video');
                    if(v){
                      var src=v.currentSrc||v.src||(v.querySelector('source')&&v.querySelector('source').src)||'';
                      var low=src.toLowerCase();
                      if(src && src.indexOf('http')===0 && low.indexOf('bigbuckbunny')===-1 && low.indexOf('test-videos')===-1 && low.indexOf('/av1/')===-1) return src;
                      v.muted=true; if(v.play) try{v.play().catch(function(){});}catch(e){}
                    }
                    \(clickJs)
                  } catch(e) {}
                  return '';
                })();
                """
                wv.evaluateJavaScript(probeJs) { [weak self] result, _ in
                    guard let self = self, !self.embedCompleted,
                          let raw = result as? String, !raw.isEmpty else { return }
                    let clean = raw.replacingOccurrences(of: "\\/", with: "/")
                    if let mime = self.classifyMediaStreamUrl(clean) {
                        self.finishEmbedExtraction(streamUrl: clean, mimeType: mime, error: nil)
                    }
                }
            }
        }
    }

    // MARK: - VK & YouTube Native Helpers

    private func isVkEmbedUrl(_ rawUrl: String) -> Bool {
        guard let host = URL(string: rawUrl)?.host?.lowercased() else { return false }
        return host == "vk.ru" || host.hasSuffix(".vk.ru") ||
            host == "vk.com" || host.hasSuffix(".vk.com") ||
            host == "vkvideo.ru" || host.hasSuffix(".vkvideo.ru")
    }

    private func syncHttpGetText(_ urlStr: String, headers: [String: String]) -> String? {
        guard let url = URL(string: urlStr) else { return nil }
        var req = URLRequest(url: url)
        req.timeoutInterval = 9
        for (k, v) in headers {
            req.setValue(v, forHTTPHeaderField: k)
        }
        let sem = DispatchSemaphore(value: 0)
        var out: String?
        URLSession.shared.dataTask(with: req) { data, resp, _ in
            defer { sem.signal() }
            if let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode),
               let data = data {
                out = String(data: data, encoding: .utf8)
            }
        }.resume()
        _ = sem.wait(timeout: .now() + 10)
        return out
    }

    private func extractVkStreamFromEmbed(_ embedUrl: String) -> (String, String)? {
        guard let components = URLComponents(string: embedUrl),
              let host = components.host else { return nil }
        var oid = components.queryItems?.first(where: { $0.name == "oid" })?.value
        var id = components.queryItems?.first(where: { $0.name == "id" })?.value
        let hash = components.queryItems?.first(where: { $0.name == "hash" })?.value

        if (oid == nil || id == nil), let regex = try? NSRegularExpression(pattern: "/video(-?\\d+)_(\\d+)") {
            let path = components.path
            let range = NSRange(path.startIndex..<path.endIndex, in: path)
            if let match = regex.firstMatch(in: path, range: range),
               let r1 = Range(match.range(at: 1), in: path),
               let r2 = Range(match.range(at: 2), in: path) {
                oid = String(path[r1])
                id = String(path[r2])
            }
        }

        let hostOrigin = "https://\(host)"
        let targetUrl: String
        if components.path.contains("video_ext.php") || oid == nil || id == nil {
            targetUrl = embedUrl
        } else {
            let hashParam = (hash != nil && !(hash?.isEmpty ?? true)) ? "&hash=\(hash!)" : ""
            targetUrl = "\(hostOrigin)/video_ext.php?oid=\(oid!)&id=\(id!)\(hashParam)"
        }

        let ua = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        guard let html = syncHttpGetText(targetUrl, headers: ["User-Agent": ua, "Referer": "https://jobbmintatv.pro/"]) else {
            return nil
        }

        for h in [1080, 720, 480, 360] {
            if let regex = try? NSRegularExpression(pattern: "\"(?:url\(h)|mp4_\(h))\"\\s*:\\s*\"([^\"]+)\""),
               let match = regex.firstMatch(in: html, range: NSRange(html.startIndex..<html.endIndex, in: html)),
               let r1 = Range(match.range(at: 1), in: html) {
                let u = String(html[r1]).replacingOccurrences(of: "\\/", with: "/")
                if u.hasPrefix("http") { return (u, "video/mp4") }
            }
        }
        if let regex = try? NSRegularExpression(pattern: "\"hls\"\\s*:\\s*\"([^\"]+)\""),
           let match = regex.firstMatch(in: html, range: NSRange(html.startIndex..<html.endIndex, in: html)),
           let r1 = Range(match.range(at: 1), in: html) {
            let u = String(html[r1]).replacingOccurrences(of: "\\/", with: "/")
            if u.hasPrefix("http") { return (u, "application/x-mpegURL") }
        }
        return nil
    }

    private func fetchYoutubeDirectMp4(videoId: String, completion: @escaping (String?) -> Void) {
        guard let apiUrl = URL(string: "https://www.youtube.com/youtubei/v1/player?prettyPrint=false") else {
            completion(nil)
            return
        }
        var req = URLRequest(url: apiUrl)
        req.httpMethod = "POST"
        req.timeoutInterval = 7
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip", forHTTPHeaderField: "User-Agent")

        let payload: [String: Any] = [
            "videoId": videoId,
            "context": [
                "client": [
                    "clientName": "ANDROID_VR",
                    "clientVersion": "1.60.19",
                    "deviceMake": "Oculus",
                    "deviceModel": "Quest 3",
                    "osName": "Android",
                    "osVersion": "12L",
                    "androidSdkVersion": 32,
                    "hl": "hu",
                    "gl": "HU",
                ]
            ],
            "contentCheckOk": true,
            "racyCheckOk": true,
        ]
        req.httpBody = try? JSONSerialization.data(withJSONObject: payload)

        URLSession.shared.dataTask(with: req) { data, resp, _ in
            guard let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode),
                  let data = data,
                  let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let streaming = json["streamingData"] as? [String: Any],
                  let formats = streaming["formats"] as? [[String: Any]] else {
                completion(nil)
                return
            }

            var bestUrl: String?
            var bestScore = -1
            for f in formats {
                let u = f["url"] as? String ?? ""
                let mime = (f["mimeType"] as? String ?? "").lowercased()
                let h = f["height"] as? Int ?? 0
                if !u.isEmpty && mime.contains("video/mp4") {
                    let h264 = mime.contains("avc1") || (!mime.contains("av01") && !mime.contains("vp09") && !mime.contains("vp9"))
                    let score = (h264 ? 10000 : 0) + h
                    if score > bestScore {
                        bestScore = score
                        bestUrl = u
                    }
                }
            }
            completion(bestUrl)
        }.resume()
    }

    private func launchYouTubeDial(
        host: String,
        videoId: String,
        positionSeconds: Int,
        completion: @escaping (Bool) -> Void
    ) {
        guard let url = URL(string: "http://\(host):8008/apps/YouTube") else {
            completion(false)
            return
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 6
        req.setValue("text/plain; charset=UTF-8", forHTTPHeaderField: "Content-Type")
        var body = "v=\(videoId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? videoId)"
        if positionSeconds > 0 {
            body += "&t=\(positionSeconds)"
        }
        req.httpBody = body.data(using: .utf8)
        URLSession.shared.dataTask(with: req) { _, resp, _ in
            if let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode) {
                completion(true)
            } else {
                completion(false)
            }
        }.resume()
    }
}
