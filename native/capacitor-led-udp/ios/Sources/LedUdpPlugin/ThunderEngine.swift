import AVFoundation
import Foundation
import UIKit

/// Plays the bundled thunder clips with per-voice speed, low-pass, volume
/// and pan. Runs in AVAudioEngine so it does not depend on the web view's
/// tap-to-unlock rules, and a peak limiter keeps overlapping claps clean.
final class ThunderEngine {
    static let shared = ThunderEngine()

    private static let voiceCount = 8

    private final class Voice {
        let player = AVAudioPlayerNode()
        let speed = AVAudioUnitVarispeed()
        let eq = AVAudioUnitEQ(numberOfBands: 1)
        /// Volume and pan live here, on the node wired straight into the mix.
        let level = AVAudioMixerNode()
        var endsAt: TimeInterval = 0
        var startedAt: TimeInterval = 0
    }

    private let queue = DispatchQueue(label: "cloud-illumination.thunder")
    private var engine = AVAudioEngine()
    private let format = AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 2)!
    private var voices: [Voice] = []
    private var submix = AVAudioMixerNode()
    private var limiter: AVAudioUnitEffect?
    private var built = false
    private var buffers: [String: AVAudioPCMBuffer] = [:]
    private var bed: AVAudioPlayer?
    private var bedPath: String?
    private var bedGain: Float = 0
    private var observers: [NSObjectProtocol] = []

    private init() {
        let center = NotificationCenter.default
        observers.append(center.addObserver(
            forName: AVAudioSession.interruptionNotification, object: nil, queue: nil
        ) { [weak self] note in
            guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  AVAudioSession.InterruptionType(rawValue: raw) == .ended else { return }
            self?.queue.async { self?.resume() }
        })
        observers.append(center.addObserver(
            forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: nil
        ) { [weak self] _ in
            self?.queue.async { self?.rebuild() }
        })
        observers.append(center.addObserver(
            forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil
        ) { [weak self] _ in
            self?.queue.async { self?.resume() }
        })
    }

    // MARK: - Public, called from the plugin

    func prepare(paths: [String], completion: @escaping (String?) -> Void) {
        queue.async {
            let error = self.ensureRunning()
            for path in paths { _ = self.buffer(for: path) }
            completion(error)
        }
    }

    func play(path: String, gain: Float, pan: Float, rate: Float, lowpassHz: Float,
              completion: @escaping (String?) -> Void) {
        queue.async {
            if let error = self.ensureRunning() {
                completion(error)
                return
            }
            guard let buffer = self.buffer(for: path) else {
                completion("Could not load \(path)")
                return
            }
            let voice = self.takeVoice()
            voice.player.stop()
            let clampedRate = max(0.5, min(2, rate))
            voice.speed.rate = clampedRate
            let band = voice.eq.bands[0]
            band.filterType = .lowPass
            band.frequency = max(200, min(20_000, lowpassHz))
            band.bandwidth = 0.7
            band.bypass = false
            voice.level.outputVolume = max(0, min(1, gain))
            voice.level.pan = max(-1, min(1, pan))
            let now = ProcessInfo.processInfo.systemUptime
            let seconds = Double(buffer.frameLength) / buffer.format.sampleRate / Double(clampedRate)
            voice.startedAt = now
            voice.endsAt = now + seconds
            voice.player.scheduleBuffer(buffer, at: nil, options: [], completionHandler: nil)
            voice.player.play()
            completion(nil)
        }
    }

    func setBed(path: String?, gain: Float) {
        queue.async {
            guard let path = path, gain > 0 else {
                guard self.bedPath != nil else { return }
                self.bed?.setVolume(0, fadeDuration: 0.6)
                let current = self.bed
                self.queue.asyncAfter(deadline: .now() + 0.7) {
                    guard self.bedPath == nil, self.bed === current else { return }
                    current?.pause()
                }
                self.bedPath = nil
                return
            }
            _ = self.ensureRunning()
            let level = max(0, min(1, gain))
            self.bedGain = level
            if self.bedPath == path, let bed = self.bed {
                if !bed.isPlaying { bed.play() }
                bed.setVolume(level, fadeDuration: 0.4)
                return
            }
            guard let url = self.fileURL(for: path),
                  let next = try? AVAudioPlayer(contentsOf: url) else { return }
            self.bed?.stop()
            next.numberOfLoops = -1
            next.volume = 0
            next.prepareToPlay()
            next.play()
            next.setVolume(level, fadeDuration: 1.2)
            self.bed = next
            self.bedPath = path
        }
    }

    // MARK: - Engine

    private func activateSession() {
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
        try? session.setActive(true)
    }

    private func build() {
        engine.attach(submix)
        let description = AudioComponentDescription(
            componentType: kAudioUnitType_Effect,
            componentSubType: kAudioUnitSubType_PeakLimiter,
            componentManufacturer: kAudioUnitManufacturer_Apple,
            componentFlags: 0,
            componentFlagsMask: 0
        )
        let peak = AVAudioUnitEffect(audioComponentDescription: description)
        engine.attach(peak)
        engine.connect(submix, to: peak, format: format)
        engine.connect(peak, to: engine.mainMixerNode, format: format)
        limiter = peak
        for _ in 0..<Self.voiceCount {
            let voice = Voice()
            engine.attach(voice.player)
            engine.attach(voice.speed)
            engine.attach(voice.eq)
            engine.attach(voice.level)
            engine.connect(voice.player, to: voice.speed, format: format)
            engine.connect(voice.speed, to: voice.eq, format: format)
            engine.connect(voice.eq, to: voice.level, format: format)
            engine.connect(voice.level, to: submix, format: format)
            voices.append(voice)
        }
        built = true
    }

    private func ensureRunning() -> String? {
        activateSession()
        if !built { build() }
        if engine.isRunning { return nil }
        engine.prepare()
        do {
            try engine.start()
            return nil
        } catch {
            return "Thunder could not start: \(error.localizedDescription)"
        }
    }

    private func resume() {
        guard built else { return }
        activateSession()
        if !engine.isRunning {
            engine.prepare()
            try? engine.start()
        }
        if bedPath != nil, let bed = bed, !bed.isPlaying { bed.play() }
    }

    private func rebuild() {
        engine.stop()
        engine = AVAudioEngine()
        submix = AVAudioMixerNode()
        limiter = nil
        voices = []
        built = false
        let path = bedPath
        bed?.stop()
        bed = nil
        bedPath = nil
        buffers = [:]
        _ = ensureRunning()
        if let path = path { setBed(path: path, gain: bedGain) }
    }

    private func takeVoice() -> Voice {
        let now = ProcessInfo.processInfo.systemUptime
        if let idle = voices.first(where: { $0.endsAt <= now }) { return idle }
        return voices.min(by: { $0.startedAt < $1.startedAt })!
    }

    // MARK: - Clips

    /// Only files inside the bundled web assets' audio folder are playable.
    private func fileURL(for path: String) -> URL? {
        let trimmed = path.hasPrefix("/") ? String(path.dropFirst()) : path
        guard trimmed.hasPrefix("audio/"), !trimmed.contains("..") else { return nil }
        guard let root = Bundle.main.resourceURL?.appendingPathComponent("public") else { return nil }
        let url = root.appendingPathComponent(trimmed)
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

    private func buffer(for path: String) -> AVAudioPCMBuffer? {
        if let cached = buffers[path] { return cached }
        guard let url = fileURL(for: path),
              let file = try? AVAudioFile(forReading: url) else { return nil }
        let source = file.processingFormat
        let frames = AVAudioFrameCount(file.length)
        guard frames > 0,
              let raw = AVAudioPCMBuffer(pcmFormat: source, frameCapacity: frames),
              (try? file.read(into: raw)) != nil else { return nil }
        let result: AVAudioPCMBuffer?
        if source.sampleRate == format.sampleRate && source.channelCount == format.channelCount
            && source.commonFormat == format.commonFormat && !source.isInterleaved {
            result = raw
        } else {
            result = convert(raw, from: source)
        }
        if let result = result { buffers[path] = result }
        return result
    }

    private func convert(_ input: AVAudioPCMBuffer, from source: AVAudioFormat) -> AVAudioPCMBuffer? {
        guard let converter = AVAudioConverter(from: source, to: format) else { return nil }
        let ratio = format.sampleRate / source.sampleRate
        let capacity = AVAudioFrameCount(Double(input.frameLength) * ratio + 1024)
        guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
        var fed = false
        var error: NSError?
        converter.convert(to: output, error: &error) { _, status in
            if fed {
                status.pointee = .endOfStream
                return nil
            }
            fed = true
            status.pointee = .haveData
            return input
        }
        return error == nil ? output : nil
    }
}
