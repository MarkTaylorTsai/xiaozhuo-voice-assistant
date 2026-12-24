import AVFoundation
import Foundation
import Observation

// 通話：手機的麥克風聲音（16 kHz、16-bit 單聲道）一路送給電腦；電腦聽出一句話就辨識、交給小桌，
// 他的回答一句一句合成 mp3 傳回來播放。聲音走 AVAudioEngine 的通話模式（voice processing），iPhone 自己會消回音，
// 所以開擴音也不會把小桌自己的聲音當成你在講話。
@MainActor @Observable final class CallSession: Identifiable {
    enum Phase: Equatable { case connecting, listening, hearing, thinking, speaking, ended(String) }
    let id = UUID()
    let name: String
    var phase: Phase = .connecting
    var heard = ""
    var said = ""
    var muted = false { didSet { audio.muted = muted } }
    var started = Date()
    var onEnd: (() -> Void)?

    private let api: Api
    private var ws: URLSessionWebSocketTask?
    private let audio = CallAudio()
    private var finished = false

    init(api: Api, name: String) {
        self.api = api
        self.name = name
    }

    func start() {
        Task {
            let ok = await AVAudioApplication.requestRecordPermission()
            guard ok else { end("沒有麥克風權限：請到「設定 → 小桌」打開麥克風。"); return }
            do {
                let t = try api.socket("/phone/call")
                ws = t
                t.resume()
                receive(t)
                audio.onFrame = { [weak t] data in t?.send(.data(data)) { _ in } }
                audio.onPlaying = { [weak self] on in
                    Task { @MainActor in
                        guard let self, let ws = self.ws else { return }
                        ws.send(.string("{\"type\":\"playing\",\"on\":\(on)}")) { _ in }
                        if on { self.phase = .speaking } else if self.phase == .speaking { self.phase = .listening }
                    }
                }
                try audio.start()
                started = Date()
            } catch {
                end("通話開不起來：\(error.localizedDescription)")
            }
        }
    }

    private func receive(_ t: URLSessionWebSocketTask) {
        t.receive { [weak self] r in
            Task { @MainActor in
                guard let self, !self.finished else { return }
                switch r {
                case .success(.string(let s)): self.control(Data(s.utf8)); self.receive(t)
                case .success(.data(let d)): self.audio.play(mp3: d); self.receive(t)
                case .failure: self.end(self.phase == .connecting ? "連不上電腦。" : "通話斷了。")
                @unknown default: self.receive(t)
                }
            }
        }
    }

    private struct Control: Decodable { let type: String; let state: String?; let text: String? }
    private func control(_ d: Data) {
        guard let c = try? JSONDecoder().decode(Control.self, from: d) else { return }
        switch c.type {
        case "state":
            switch c.state {
            case "listening": if phase != .speaking { phase = .listening }
            case "hearing": phase = .hearing
            case "thinking": phase = .thinking
            default: break
            }
        case "heard": heard = c.text ?? ""; said = ""
        case "say": said = said.isEmpty ? (c.text ?? "") : said + (c.text ?? "")
        case "stop": audio.stopPlayback()
        default: break
        }
    }

    func hangup() {
        ws?.send(.string("{\"type\":\"hangup\"}")) { _ in }
        end("")
    }

    private func end(_ why: String) {
        guard !finished else { return }
        finished = true
        audio.stop()
        ws?.cancel(with: .normalClosure, reason: nil)
        ws = nil
        phase = .ended(why)
        if why.isEmpty { onEnd?() }
    }
    func close() { onEnd?() }

    #if DEBUG
    // 測試用（模擬器沒有真的人講話）：把一個錄好的聲音檔當成麥克風送出去。
    func playFile(_ url: URL) { audio.feed(file: url) }
    #endif
}

final class CallAudio {
    private let engine = AVAudioEngine()
    private let player = AVAudioPlayerNode()
    private let outFormat = AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1)!
    private let sendFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)!
    private var converter: AVAudioConverter?
    private let lock = NSLock()
    private var queued = 0
    private var running = false
    var muted = false
    var feeding = false
    var onFrame: ((Data) -> Void)?
    var onPlaying: ((Bool) -> Void)?

    func start() throws {
        let s = AVAudioSession.sharedInstance()
        try s.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetoothHFP])
        try s.setActive(true)
        let input = engine.inputNode
        try? input.setVoiceProcessingEnabled(true)
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: outFormat)
        let inFormat = input.outputFormat(forBus: 0)
        if inFormat.sampleRate > 0 {
            converter = AVAudioConverter(from: inFormat, to: sendFormat)
            input.installTap(onBus: 0, bufferSize: 1024, format: inFormat) { [weak self] buf, _ in
                guard let self, !self.muted, !self.feeding else { return }
                if let d = self.convert(buf) { self.onFrame?(d) }
            }
        }
        engine.prepare()
        try engine.start()
        player.play()
        running = true
    }

    private func convert(_ buf: AVAudioPCMBuffer) -> Data? {
        guard let conv = converter else { return nil }
        let cap = AVAudioFrameCount(Double(buf.frameLength) * sendFormat.sampleRate / buf.format.sampleRate + 64)
        guard let out = AVAudioPCMBuffer(pcmFormat: sendFormat, frameCapacity: cap) else { return nil }
        var fed = false
        var err: NSError?
        conv.convert(to: out, error: &err) { _, status in
            if fed { status.pointee = .noDataNow; return nil }
            fed = true
            status.pointee = .haveData
            return buf
        }
        guard out.frameLength > 0, let p = out.int16ChannelData else { return nil }
        return Data(bytes: p[0], count: Int(out.frameLength) * 2)
    }

    // 一句 mp3：解開、轉成播放的格式、排進播放器。
    func play(mp3: Data) {
        guard running else { return }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mp3")
        do {
            try mp3.write(to: url)
            defer { try? FileManager.default.removeItem(at: url) }
            let f = try AVAudioFile(forReading: url)
            guard let buf = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: AVAudioFrameCount(f.length)) else { return }
            try f.read(into: buf)
            guard let ready = resample(buf, to: outFormat) else { return }
            lock.lock(); queued += 1; let first = queued == 1; lock.unlock()
            if first { onPlaying?(true) }
            player.scheduleBuffer(ready, completionCallbackType: .dataPlayedBack) { [weak self] _ in self?.played() }
            if !player.isPlaying { player.play() }
        } catch {}
    }

    private func played() {
        lock.lock(); queued = max(0, queued - 1); let idle = queued == 0; lock.unlock()
        if idle { onPlaying?(false) }
    }

    func stopPlayback() {
        lock.lock(); queued = 0; lock.unlock()
        player.stop()
        player.play()
        onPlaying?(false)
    }

    private func resample(_ buf: AVAudioPCMBuffer, to format: AVAudioFormat) -> AVAudioPCMBuffer? {
        if buf.format == format { return buf }
        guard let conv = AVAudioConverter(from: buf.format, to: format),
              let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(Double(buf.frameLength) * format.sampleRate / buf.format.sampleRate + 64)) else { return nil }
        var fed = false
        var err: NSError?
        conv.convert(to: out, error: &err) { _, status in
            if fed { status.pointee = .endOfStream; return nil }
            fed = true
            status.pointee = .haveData
            return buf
        }
        return out
    }

    func stop() {
        guard running else { return }
        running = false
        engine.inputNode.removeTap(onBus: 0)
        player.stop()
        engine.stop()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    #if DEBUG
    func feed(file url: URL) {
        guard let f = try? AVAudioFile(forReading: url),
              let buf = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: AVAudioFrameCount(f.length)),
              (try? f.read(into: buf)) != nil,
              let conv = AVAudioConverter(from: buf.format, to: sendFormat) else { return }
        conv.sampleRateConverterQuality = AVAudioQuality.high.rawValue
        let cap = AVAudioFrameCount(Double(buf.frameLength) * 16000 / buf.format.sampleRate + 1024)
        guard let out = AVAudioPCMBuffer(pcmFormat: sendFormat, frameCapacity: cap) else { return }
        var fed = false
        var err: NSError?
        conv.convert(to: out, error: &err) { _, s in if fed { s.pointee = .endOfStream; return nil }; fed = true; s.pointee = .haveData; return buf }
        guard let p = out.int16ChannelData else { return }
        let all = Data(bytes: p[0], count: Int(out.frameLength) * 2) + Data(count: 32000 * 2)   // 後面接兩秒安靜，讓電腦知道講完了
        feeding = true
        Thread.detachNewThread { [weak self] in
            var off = 0
            while off < all.count, let self {
                let n = min(640, all.count - off)
                self.onFrame?(all.subdata(in: off..<off + n))
                off += n
                Thread.sleep(forTimeInterval: 0.02)
            }
            self?.feeding = false
        }
    }
    #endif
}
