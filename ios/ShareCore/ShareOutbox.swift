import Foundation

// ── 分享的寄件匣（App Group 裡，App 和分享延伸功能共用） ─────────────────
// 按下傳送的那一刻先整包存進來，電腦確定收到才拿掉；中途斷線、延伸功能被系統關掉都還在，App 打開會接著送。
//   ShareStaging/<編號>/files/…            還在小視窗裡、沒按傳送的
//   ShareOutbox/<訊息編號>/job.json、files/…  按了傳送、還沒確定送到的
struct ShareItem: Codable, Hashable, Identifiable {
    var id = UUID().uuidString
    var name: String
    var file: String              // files/ 底下的檔名（自己編的，不用外來的名字當路徑）
    var size: Int
    var kind: String              // image / file
    var uploadId: String?         // 上傳到一半的編號和進度，重試時接著傳
    var sent = 0
    var fileId: String?           // 電腦已經整個收到
}

struct ShareJob: Codable, Hashable, Identifiable {
    var id: String                // 訊息編號 cid：電腦靠它擋重複
    var computerId: String
    var computerName: String
    var text: String
    var items: [ShareItem]
    var at = Date()
    var anchor: Int?              // 第一次送之前，電腦最後一則訊息的編號（之後從這裡找有沒有已經收到）
    var sendTried = false         // 送過 /phone/send，但不確定電腦有沒有收到
    var deviceId: String?         // fileId 是用哪個配對上傳的
    var error: String?
    var stopped = false           // 不是網路問題（例如取消配對了），要人處理，不自動重試

    var images: Int { items.filter { $0.kind == "image" }.count }
    var summary: String { ShareFormat.summary(images: images, files: items.count - images, hasText: !text.isEmpty) }
}

enum ShareOutbox {
    struct Failure: LocalizedError { let errorDescription: String? }
    private static let fm = FileManager.default
    private static func dir(_ name: String) throws -> URL {
        guard let root = SharedComputers.root else { throw Failure(errorDescription: "讀不到小桌的共用空間，請重新安裝 App。") }
        let d = root.appendingPathComponent(name, isDirectory: true)
        try fm.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }

    // ── 還沒按傳送 ──────────────────────────────────────────
    static func newStaging() throws -> URL {
        let d = try dir("ShareStaging").appendingPathComponent(UUID().uuidString, isDirectory: true)
        try fm.createDirectory(at: d.appendingPathComponent("files", isDirectory: true), withIntermediateDirectories: true)
        return d
    }
    // 小視窗開著時被系統關掉，會留下沒按傳送的暫存檔；一天以後清掉。
    static func sweepStaging() {
        guard let d = try? dir("ShareStaging"), let l = try? fm.contentsOfDirectory(at: d, includingPropertiesForKeys: [.contentModificationDateKey]) else { return }
        for u in l {
            let t = (try? u.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? Date()
            if Date().timeIntervalSince(t) > 86400 { try? fm.removeItem(at: u) }
        }
    }

    // 按下傳送：寫好 job.json 再整個資料夾改名搬進寄件匣（一次到位，不會有半套的）。
    static func commit(_ job: ShareJob, staging: URL) throws {
        try JSONEncoder().encode(job).write(to: staging.appendingPathComponent("job.json"), options: .atomic)
        try fm.moveItem(at: staging, to: try dir("ShareOutbox").appendingPathComponent(job.id, isDirectory: true))
    }

    // ── 寄件匣 ─────────────────────────────────────────────
    static func folder(_ id: String) throws -> URL { try dir("ShareOutbox").appendingPathComponent(id, isDirectory: true) }
    static func fileURL(_ job: ShareJob, _ item: ShareItem) throws -> URL { try folder(job.id).appendingPathComponent("files").appendingPathComponent(item.file) }
    static func load(_ id: String) -> ShareJob? {
        guard let u = try? folder(id).appendingPathComponent("job.json"), let d = try? Data(contentsOf: u) else { return nil }
        return try? JSONDecoder().decode(ShareJob.self, from: d)
    }
    static func all() -> [ShareJob] {
        guard let d = try? dir("ShareOutbox"), let l = try? fm.contentsOfDirectory(atPath: d.path) else { return [] }
        return l.compactMap(load).sorted { $0.at < $1.at }
    }
    static func save(_ job: ShareJob) throws {
        try JSONEncoder().encode(job).write(to: try folder(job.id).appendingPathComponent("job.json"), options: .atomic)
    }
    static func remove(_ id: String) { if let u = try? folder(id) { try? fm.removeItem(at: u) } }

    // ── 誰正在送 ───────────────────────────────────────────
    // App 和延伸功能是兩個程式，同一件只讓一邊送。送的那邊每 10 秒更新一次時間；45 秒沒動靜就當它被系統關掉了，另一邊可以接手。
    // 萬一真的兩邊都送了，電腦還會用訊息編號擋掉第二則。
    static let leaseSeconds: TimeInterval = 45
    private static func leaseURL(_ id: String) throws -> URL { try folder(id).appendingPathComponent("lease") }
    static func leased(_ id: String) -> Bool {
        guard let u = try? leaseURL(id), let t = (try? fm.attributesOfItem(atPath: u.path))?[.modificationDate] as? Date else { return false }
        return abs(Date().timeIntervalSince(t)) < leaseSeconds
    }
    static func takeLease(_ id: String) -> Bool {
        guard let u = try? leaseURL(id) else { return false }
        if fm.fileExists(atPath: u.path) {
            if leased(id) { return false }
            try? fm.removeItem(at: u)
        }
        let fd = open(u.path, O_CREAT | O_EXCL | O_WRONLY, 0o600)
        guard fd >= 0 else { return false }
        close(fd)
        return true
    }
    static func touchLease(_ id: String) { if let u = try? leaseURL(id) { try? fm.setAttributes([.modificationDate: Date()], ofItemAtPath: u.path) } }
    static func releaseLease(_ id: String) { if let u = try? leaseURL(id) { try? fm.removeItem(at: u) } }
}
