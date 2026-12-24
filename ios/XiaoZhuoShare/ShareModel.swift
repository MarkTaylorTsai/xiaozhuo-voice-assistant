import Foundation
import Observation
import UIKit
import UniformTypeIdentifiers

@MainActor @Observable final class ShareModel {
    enum Phase: Equatable { case loading(Int, Int), unpaired, editing, sending, sent, waiting(String), failed(String) }
    struct Row: Identifiable {
        let id = UUID().uuidString
        var name: String
        var url: URL?
        var size = 0
        var kind = "file"
        var thumb: UIImage?
        var note: String?            // 例如「已轉成 JPG」
        var problem: String?         // 有問題的要先拿掉才能傳
    }

    var phase: Phase = .loading(0, 0)
    var rows: [Row] = []
    var urls: [String] = []
    var texts: [String] = []
    var note = ""
    var computers: [Computer] = []
    var target = ""                  // Computer.id
    var progress = 0.0
    var alert: String?
    var close: (Bool) -> Void = { _ in }

    private var staging: URL?
    private var jobId: String?
    private var work: Task<Void, Never>?

    var targetName: String { computers.first { $0.id == target }?.name ?? "" }
    var tooMany: Bool { rows.count > ShareFormat.maxItems }
    var hasProblem: Bool { rows.contains { $0.problem != nil } }
    var canSend: Bool { phase == .editing && !tooMany && !hasProblem && !(rows.isEmpty && urls.isEmpty && texts.isEmpty) }

    // ── 讀進來 ─────────────────────────────────────────────
    func start(_ items: [NSExtensionItem]) async {
        ShareOutbox.sweepStaging()
        computers = SharedComputers.load()
        guard let c = SharedComputers.preferred(computers) else { phase = .unpaired; return }
        target = c.id
        let dir: URL
        do { let s = try ShareOutbox.newStaging(); staging = s; dir = s.appendingPathComponent("files", isDirectory: true) }
        catch { phase = .failed(error.localizedDescription); return }

        let all = items.flatMap { $0.attachments ?? [] }
        for (i, p) in all.enumerated() {
            phase = .loading(i + 1, all.count)
            do {
                switch try await Intake.read(p, into: dir) {
                case .file(let u, let name): rows.append(await Task.detached(priority: .userInitiated) { Self.row(u, name, dir) }.value)
                case .link(let s): if !urls.contains(s) { urls.append(s) }
                case .text(let s): add(text: s, dir)
                }
            } catch { rows.append(Row(name: ShareFormat.cleanName(p.suggestedName ?? "第 \(i + 1) 個項目"), problem: error.localizedDescription)) }
        }
        // 網頁標題、LINE 的說明文字這類附帶的字
        for t in items.compactMap({ $0.attributedContentText?.string.trimmingCharacters(in: .whitespacesAndNewlines) }) where !t.isEmpty && !texts.contains(where: { $0.contains(t) }) && !urls.contains(t) { add(text: t, dir) }
        if rows.isEmpty && urls.isEmpty && texts.isEmpty { phase = .failed("沒有讀到可以傳的內容"); return }
        phase = .editing
    }

    private func add(text: String, _ dir: URL) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        if URL(string: t)?.scheme?.hasPrefix("http") == true, !t.contains(where: \.isWhitespace) { if !urls.contains(t) { urls.append(t) }; return }
        if texts.reduce(t.utf16.count, { $0 + $1.utf16.count }) <= ShareFormat.maxInline { texts.append(t); return }
        // 太長：改成文字檔附上，不截斷
        if case .file(let u, let name)? = try? Intake.write(Data(t.utf8), name: "分享的文字.txt", dir) { rows.append(Self.row(u, name, dir)) }
    }

    private nonisolated static func row(_ u: URL, _ name: String, _ dir: URL) -> Row {
        var r = Row(name: name, url: u)
        let head = (try? FileHandle(forReadingFrom: u)).flatMap { h -> Data? in defer { try? h.close() }; return try? h.read(upToCount: 16) } ?? Data()
        let type = UTType(filenameExtension: (name as NSString).pathExtension)
        if ShareFormat.imageKind(head) != nil { r.kind = "image" }
        else if type?.conforms(to: .image) == true, type != .svg, let j = Intake.toJPEG(u, dir) {
            try? FileManager.default.removeItem(at: u)
            r.url = j
            r.kind = "image"
            r.name = ((name as NSString).deletingPathExtension) + ".jpg"
            r.note = "已轉成 JPG"
        }
        r.size = ((try? FileManager.default.attributesOfItem(atPath: r.url!.path)[.size]) as? NSNumber)?.intValue ?? 0
        if r.kind == "image", let c = Intake.thumbnail(r.url!, max: 132) { r.thumb = UIImage(cgImage: c) }
        if r.size == 0 { r.problem = "這個檔案是空的，不能傳" }
        if r.size > ShareFormat.maxFile { r.problem = "太大了，單一檔案最多 200 MB" }
        return r
    }

    func drop(_ r: Row) {
        rows.removeAll { $0.id == r.id }
        if let u = r.url { try? FileManager.default.removeItem(at: u) }
    }

    // ── 傳送 ───────────────────────────────────────────────
    func send() {
        guard canSend, let staging, let c = computers.first(where: { $0.id == target }) else { return }
        let text = ShareFormat.message(note: String(note.prefix(ShareFormat.maxNote)), urls: urls, texts: texts)
        let job = ShareJob(id: "share-" + UUID().uuidString, computerId: c.computerId, computerName: c.name, text: text,
                           items: rows.compactMap { r in r.url.map { ShareItem(name: r.name, file: $0.lastPathComponent, size: r.size, kind: r.kind) } })
        do { try ShareOutbox.commit(job, staging: staging) } catch { alert = "存不進手機：\(error.localizedDescription)"; return }
        self.staging = nil
        jobId = job.id
        run(tries: 3)
    }
    var canRetry: Bool { jobId != nil }
    func retry() { run(tries: 1) }

    private func run(tries: Int) {
        guard let id = jobId else { return }
        phase = .sending
        work = Task {
            for n in 1...tries {
                let r = await ShareSender.deliver(id) { p in Task { @MainActor in self.progress = p } }
                if Task.isCancelled { return }
                switch r {
                case .sent:
                    progress = 1
                    phase = .sent
                    UINotificationFeedbackGenerator().notificationOccurred(.success)
                    try? await Task.sleep(nanoseconds: 1_600_000_000)
                    close(true)
                    return
                case .busy: phase = .waiting("小桌 App 正在接著送這一份"); return
                case .failed(let why): phase = .failed(why); return
                case .waiting(let why):
                    if n == tries { phase = .waiting(why); return }
                    try? await Task.sleep(nanoseconds: UInt64(n) * 2_000_000_000)
                }
            }
        }
    }

    // 已經按過傳送：東西留在寄件匣，App 會接著送。還沒按：丟掉暫存。
    func finish() {
        work?.cancel()
        let committed = jobId != nil
        gone()
        close(committed)
    }
    func gone() {
        if let s = staging { try? FileManager.default.removeItem(at: s); staging = nil }
    }
}
