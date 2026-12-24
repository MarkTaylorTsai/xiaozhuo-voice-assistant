import Foundation

// 簽章和送請求的部分在 ShareCore/ApiCore.swift（跟分享延伸功能共用）。
extension Api {
    // ── 配對（不用簽章：還沒有）─────────────────────────────
    struct PairResult: Decodable { let deviceId: String; let computerId: String; let computer: String; let last: Int }
    static func pair(base: String, code: String, name: String, key: Data) async throws -> PairResult {
        var r = URLRequest(url: URL(string: base + "/phone/pair")!, timeoutInterval: 30)
        r.httpMethod = "POST"
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.httpBody = try JSONSerialization.data(withJSONObject: ["code": code, "name": name, "key": key.base64url])
        let (d, resp) = try await URLSession.shared.data(for: r)
        try check(d, resp)
        return try JSONDecoder().decode(PairResult.self, from: d)
    }

    struct SyncResult: Decodable { let computer: String; let last: Int; let messages: [Message]; let more: Bool }
    func sync(after: Int) async throws -> SyncResult {
        try JSONDecoder().decode(SyncResult.self, from: try await request("GET", "/phone/sync?after=\(after)&limit=300"))
    }

    struct SendResult: Decodable { let seq: Int }
    func send(cid: String, text: String, files: [(String, String)], replyTo: ReplyRef? = nil) async throws -> Int {
        var body: [String: Any] = ["cid": cid, "text": text, "files": files.map { ["id": $0.0, "kind": $0.1] }]
        if let r = replyTo { body["replyTo"] = ["seq": r.seq ?? 0, "from": r.from, "text": r.text] }   // 舊版電腦會忽略這個欄位
        let d = try await request("POST", "/phone/send", body: try JSONSerialization.data(withJSONObject: body))
        return try JSONDecoder().decode(SendResult.self, from: d).seq
    }

    // 分段上傳（每段 8 MB），回傳電腦那邊的檔案編號。
    struct UploadResult: Decodable { let got: Int; let fileId: String? }
    func upload(_ url: URL, name: String, progress: @escaping (Double) -> Void) async throws -> String {
        let size = ((try? FileManager.default.attributesOfItem(atPath: url.path)[.size]) as? NSNumber)?.intValue ?? 0
        guard size > 0 else { throw ApiError(message: "「\(name)」是空的") }
        guard size <= Api.maxFile else { throw ApiError(message: "「\(name)」太大了，最多 200 MB") }
        let uid = "u" + UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(24)
        let h = try FileHandle(forReadingFrom: url)
        defer { try? h.close() }
        var off = 0
        var fid: String?
        while off < size {
            guard let part = try h.read(upToCount: Api.chunk), !part.isEmpty else { break }
            let path = "/phone/upload?id=\(uid)&offset=\(off)&total=\(size)&name=\(Api.enc(name))"
            let d = try await request("POST", path, body: part, json: false, timeout: 180)
            let r = try JSONDecoder().decode(UploadResult.self, from: d)
            off += part.count
            fid = r.fileId
            progress(Double(off) / Double(size))
        }
        guard let fid else { throw ApiError(message: "「\(name)」沒有傳完") }
        return fid
    }

    // 下載到 Caches/files/<編號>/<原檔名>，已經下載過就直接用。
    static func cached(_ f: FileRef) -> URL {
        let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("files/\(f.id)", isDirectory: true)
        let safe = f.name.replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: ":", with: "_")
        return dir.appendingPathComponent(safe.isEmpty ? "file" : safe)
    }
    func download(_ f: FileRef) async throws -> URL {
        let dest = Api.cached(f)
        if FileManager.default.fileExists(atPath: dest.path) { return dest }
        let path = "/phone/file/" + Api.enc(f.id)
        var r = URLRequest(url: URL(string: base + path)!, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 300)
        r.setValue(try auth("GET", path, Data()), forHTTPHeaderField: "XiaoZhuo-Auth")
        let (tmp, resp) = try await URLSession.shared.download(for: r)
        if (resp as? HTTPURLResponse)?.statusCode != 200 { throw ApiError(message: "下載失敗（\((resp as? HTTPURLResponse)?.statusCode ?? 0)）") }
        try FileManager.default.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? FileManager.default.removeItem(at: dest)
        try FileManager.default.moveItem(at: tmp, to: dest)
        return dest
    }

    func pushToken(_ hex: String) async throws {
        try await request("POST", "/phone/push-token", body: try JSONSerialization.data(withJSONObject: ["token": hex]))
    }
    func unpair() async throws { try await request("POST", "/phone/unpair", body: Data("{}".utf8)) }

    // 背景工作：清單、單一件的完整步驟和結果。舊版的電腦沒有這個功能會回 404。
    func tasks() async throws -> TaskBoard {
        try JSONDecoder().decode(TaskBoard.self, from: try await request("GET", "/phone/tasks", timeout: 20))
    }
    private struct TaskDetail: Decodable { let task: WorkTask }
    func task(_ key: String) async throws -> WorkTask {
        try JSONDecoder().decode(TaskDetail.self, from: try await request("GET", "/phone/tasks/" + Api.enc(key), timeout: 20)).task
    }

    // 即時連線（/phone/live）和通話（/phone/call）。
    func socket(_ path: String) throws -> URLSessionWebSocketTask {
        let ws = base.replacingOccurrences(of: "^http", with: "ws", options: .regularExpression)
        var r = URLRequest(url: URL(string: ws + path)!, timeoutInterval: 20)
        r.setValue(try auth("GET", path, Data()), forHTTPHeaderField: "XiaoZhuo-Auth")
        let t = URLSession.shared.webSocketTask(with: r)
        t.maximumMessageSize = 8_000_000
        return t
    }
}
