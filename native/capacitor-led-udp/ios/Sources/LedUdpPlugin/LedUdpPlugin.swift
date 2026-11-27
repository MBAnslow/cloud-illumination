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
        CAPPluginMethod(name: "setKeepAwake", returnType: CAPPluginReturnPromise)
    ]

    private let queue = DispatchQueue(label: "cloud-illumination.led-udp")
    private var connection: NWConnection?
    private var targetHost: String?
    private var targetPort: UInt16 = 0
    private var ready = false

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
        queue.async {
            if self.connection != nil, self.targetHost == host, self.targetPort == rawPort {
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
                    connection.send(content: data, completion: .idempotent)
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
