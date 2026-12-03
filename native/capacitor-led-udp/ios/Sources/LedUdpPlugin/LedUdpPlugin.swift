import Foundation
import Network
import UIKit
import Capacitor

/// Sends already-framed E1.31 datagrams to the WLED controller. Framing
/// happens in JavaScript so the phone and the desktop relay emit the same bytes.
@objc(LedUdpPlugin)
public class LedUdpPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LedUdpPlugin"
    public let jsName = "LedUdp"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "send", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "close", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setKeepAwake", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "prepareThunder", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "playThunder", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setThunderBed", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listenAudio", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopAudio", returnType: CAPPluginReturnPromise)
    ]

    private let queue = DispatchQueue(label: "cloud-illumination.led-udp")
    private let micQueue = DispatchQueue(label: "cloud-illumination.led-mic")
    private var connection: NWConnection?
    private var targetHost: String?
    private var targetPort: UInt16 = 0
    private var ready = false
    private var lastSendErrorAt = Date.distantPast
    private var micGroup: NWConnectionGroup?
    private var micPort: UInt16 = 0
    private var lastAudioAt = Date.distantPast
    private var lastAudioPeak = false
    private var loudestAudio: (raw: Double, smooth: Double, peak: Bool, fft: [Int], hz: Double)?

    @objc func open(_ call: CAPPluginCall) {
        guard let host = call.getString("host"), !host.isEmpty else {
            call.reject("host is required")
            return
        }
        let rawPort = UInt16(clamping: call.getInt("port") ?? 5568)
        guard let port = NWEndpoint.Port(rawValue: rawPort) else {
            call.reject("invalid port")
            return
        }
        let restart = call.getBool("restart") ?? false
        queue.async {
            if !restart, self.connection != nil, self.targetHost == host, self.targetPort == rawPort {
                call.resolve()
                return
            }
            self.connection?.cancel()
            self.ready = false
            let params = NWParameters.udp
            // The controller's own access point has no internet, so iOS
            // would otherwise prefer cellular for this flow.
            params.requiredInterfaceType = .wifi
            let next = NWConnection(host: NWEndpoint.Host(host), port: port, using: params)
            next.stateUpdateHandler = { [weak self, weak next] state in
                guard let self = self, let next = next, next === self.connection else { return }
                self.handle(state)
            }
            // A ready UDP flow can lose its Wi-Fi path (walking out of range)
            // without leaving the ready state.
            next.viabilityUpdateHandler = { [weak self, weak next] viable in
                guard let self = self, let next = next, next === self.connection,
                      next.state == .ready else { return }
                self.ready = viable
                self.notifyListeners(
                    "state",
                    data: viable
                        ? ["state": "ready"]
                        : ["state": "waiting", "error": "Lost the controller's Wi-Fi"]
                )
            }
            self.connection = next
            self.targetHost = host
            self.targetPort = rawPort
            next.start(queue: self.queue)
            call.resolve()
        }
    }

    @objc func send(_ call: CAPPluginCall) {
        guard let packets = call.getArray("packets", String.self) else {
            call.reject("packets are required")
            return
        }
        queue.async {
            guard let connection = self.connection, self.ready else {
                call.resolve(["sent": false])
                return
            }
            connection.batch {
                for encoded in packets {
                    guard let data = Data(base64Encoded: encoded) else { continue }
                    connection.send(content: data, completion: .contentProcessed { error in
                        guard let error = error, connection === self.connection else { return }
                        self.reportSendError(error)
                    })
                }
            }
            call.resolve(["sent": true])
        }
    }

    @objc func close(_ call: CAPPluginCall) {
        queue.async {
            self.connection?.cancel()
            self.connection = nil
            self.targetHost = nil
            self.ready = false
            call.resolve()
        }
    }

    @objc func setKeepAwake(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? false
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = enabled
            call.resolve()
        }
    }

    /// Starts the thunder engine and decodes the given clips ahead of time.
    @objc func prepareThunder(_ call: CAPPluginCall) {
        let paths = (call.getArray("paths") as? [String]) ?? []
        ThunderEngine.shared.prepare(paths: paths) { error in
            if let error = error { call.reject(error) } else { call.resolve() }
        }
    }

    @objc func playThunder(_ call: CAPPluginCall) {
        guard let path = call.getString("path"), !path.isEmpty else {
            call.reject("path is required")
            return
        }
        ThunderEngine.shared.play(
            path: path,
            gain: call.getFloat("gain") ?? 0.5,
            pan: call.getFloat("pan") ?? 0,
            rate: call.getFloat("rate") ?? 1,
            lowpassHz: call.getFloat("lowpassHz") ?? 18_000
        ) { error in
            if let error = error { call.reject(error) } else { call.resolve() }
        }
    }

    /// Loops the storm rumble; no path (or zero gain) fades it out.
    @objc func setThunderBed(_ call: CAPPluginCall) {
        ThunderEngine.shared.setBed(path: call.getString("path"), gain: call.getFloat("gain") ?? 0)
        call.resolve()
    }

    /// Joins the WLED AudioReactive multicast group on Wi-Fi and forwards
    /// microphone summaries. A rising beat is sent at once; other packets
    /// are limited to about 20 per second.
    @objc func listenAudio(_ call: CAPPluginCall) {
        let rawPort = UInt16(clamping: call.getInt("port") ?? 11988)
        guard let port = NWEndpoint.Port(rawValue: rawPort),
              let group = try? NWMulticastGroup(for: [
                .hostPort(host: NWEndpoint.Host("239.0.0.1"), port: port)
              ]) else {
            call.reject("invalid microphone port")
            return
        }
        micQueue.async {
            if self.micGroup != nil, self.micPort == rawPort {
                call.resolve()
                return
            }
            self.micGroup?.cancel()
            self.lastAudioPeak = false
            let params = NWParameters.udp
            params.allowLocalEndpointReuse = true
            // The controller's access point has no internet, so the group has
            // to stay on Wi-Fi rather than follow the default route.
            params.requiredInterfaceType = .wifi
            let next = NWConnectionGroup(with: group, using: params)
            next.setReceiveHandler(maximumMessageSize: 256, rejectOversizedMessages: true) {
                [weak self] _, content, _ in
                guard let self = self, let content = content else { return }
                self.forwardAudio(content)
            }
            next.stateUpdateHandler = { [weak self, weak next] state in
                guard let self = self, let next = next, next === self.micGroup else { return }
                self.handleMic(state)
            }
            self.micGroup = next
            self.micPort = rawPort
            next.start(queue: self.micQueue)
            call.resolve()
        }
    }

    @objc func stopAudio(_ call: CAPPluginCall) {
        micQueue.async {
            self.micGroup?.cancel()
            self.micGroup = nil
            self.micPort = 0
            call.resolve()
        }
    }

    private func handleMic(_ state: NWConnectionGroup.State) {
        switch state {
        case .ready:
            notifyListeners("audio", data: ["kind": "status", "listening": true])
        case .waiting(let error):
            notifyListeners("audio", data: [
                "kind": "status",
                "listening": false,
                "error": "Waiting for the controller's Wi-Fi. \(error.localizedDescription)"
            ])
        case .failed(let error):
            micGroup = nil
            notifyListeners("audio", data: [
                "kind": "status",
                "listening": false,
                "error": micFailureText(error)
            ])
        default:
            break
        }
    }

    private func micFailureText(_ error: NWError) -> String {
        let text = "\(error) \(error.localizedDescription)".lowercased()
        if text.contains("entitlement") || text.contains("permission") {
            return "iOS blocked the controller microphone. Its packets are multicast, which a free Apple ID cannot receive."
        }
        return error.localizedDescription
    }

    /// About 20 summaries a second, with a new beat forwarded immediately.
    /// The loudest packet in each interval is the one sent, so a clap
    /// shorter than the interval still reaches the app.
    private func forwardAudio(_ data: Data) {
        guard let packet = parseAudio(data) else { return }
        if loudestAudio == nil || packet.raw >= loudestAudio!.raw { loudestAudio = packet }
        var sample = loudestAudio!
        sample.peak = packet.peak || sample.peak
        let peak = sample.peak
        let rising = peak && !lastAudioPeak
        let now = Date()
        if !rising, now.timeIntervalSince(lastAudioAt) < 0.05 { return }
        lastAudioAt = now
        lastAudioPeak = peak
        loudestAudio = nil
        notifyListeners("audio", data: [
            "kind": "sample",
            "sampleRaw": sample.raw,
            "sampleSmth": sample.smooth,
            "samplePeak": peak,
            "fft": sample.fft,
            "majorPeakHz": sample.hz
        ])
    }

    private func parseAudio(_ data: Data) -> (raw: Double, smooth: Double, peak: Bool, fft: [Int], hz: Double)? {
        guard data.count >= 6, data[5] == 0 else { return nil }
        let tag = String(data: data.prefix(5), encoding: .ascii)
        if tag == "00002", data.count >= 44 {
            var fft: [Int] = []
            fft.reserveCapacity(16)
            for i in 0..<16 { fft.append(Int(data[18 + i])) }
            return (floatLE(data, 8), floatLE(data, 12), data[16] > 0, fft, floatLE(data, 40))
        }
        if tag == "00001", data.count >= 88 {
            var fft: [Int] = []
            fft.reserveCapacity(16)
            for i in 0..<16 { fft.append(Int(data[53 + i])) }
            return (Double(intLE(data, 44)), Double(intLE(data, 40)), data[52] > 0, fft, doubleLE(data, 80))
        }
        return nil
    }

    private func intLE(_ data: Data, _ offset: Int) -> Int32 {
        data.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: offset, as: Int32.self) }
    }

    private func floatLE(_ data: Data, _ offset: Int) -> Double {
        let value = data.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: offset, as: Float.self) }
        return value.isFinite ? Double(value) : 0
    }

    private func doubleLE(_ data: Data, _ offset: Int) -> Double {
        let value = data.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: offset, as: Double.self) }
        return value.isFinite ? value : 0
    }

    /// One report a second at most; a refused port fails every datagram.
    private func reportSendError(_ error: NWError) {
        let now = Date()
        guard now.timeIntervalSince(lastSendErrorAt) >= 1 else { return }
        lastSendErrorAt = now
        notifyListeners("state", data: ["state": "sendError", "error": error.localizedDescription])
    }

    private func handle(_ state: NWConnection.State) {
        var payload: [String: Any] = [:]
        switch state {
        case .setup:
            payload["state"] = "setup"
        case .preparing:
            payload["state"] = "preparing"
        case .ready:
            ready = true
            payload["state"] = "ready"
        case .waiting(let error):
            ready = false
            payload["state"] = "waiting"
            payload["error"] = error.localizedDescription
        case .failed(let error):
            ready = false
            connection = nil
            targetHost = nil
            payload["state"] = "failed"
            payload["error"] = error.localizedDescription
        case .cancelled:
            ready = false
            payload["state"] = "closed"
        @unknown default:
            payload["state"] = "unknown"
        }
        notifyListeners("state", data: payload)
    }
}
