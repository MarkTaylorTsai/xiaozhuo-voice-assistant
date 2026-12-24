import Foundation
import UserNotifications

// 把寄件匣裡的一件送到電腦：檔案一段一段從磁碟讀出來上傳（不會整個載入記憶體），最後送一則訊息把全部附件和那句話合在一起。
// 用的是現有的 /phone/me、/phone/upload、/phone/send、/phone/sync，每個請求都有簽章。
enum ShareSender {
    enum Outcome: Equatable {
        case sent
        case busy                     // 另一邊（App 或小視窗）正在送
        case waiting(String)          // 連不上：留著，之後再試
        case failed(String)           // 要人處理
    }
    static let chunk = 4_000_000      // 延伸功能的記憶體上限很低，一段用 4 MB

    static func deliver(_ id: String, progress: @escaping @Sendable (Double) -> Void) async -> Outcome {
        guard ShareOutbox.load(id) != nil else { return .sent }
        guard ShareOutbox.takeLease(id) else { return .busy }
        defer { ShareOutbox.releaseLease(id) }
        guard var job = ShareOutbox.load(id) else { return .sent }      // 拿到之前另一邊剛好送完
        let beat = Task.detached { while !Task.isCancelled { try? await Task.sleep(nanoseconds: 10_000_000_000); if !Task.isCancelled { ShareOutbox.touchLease(id) } } }
        defer { beat.cancel() }
        ShareReminder.schedule(job)

        do {
            guard let c = SharedComputers.load().first(where: { $0.computerId == job.computerId }) else {
                throw ApiError(message: "跟「\(job.computerName)」的配對已經取消了，請先在小桌 App 重新配對。", status: 401)
            }
            let api = Api(base: c.baseURL, deviceId: c.deviceId, keyTag: c.id)
            let last = try await api.last()
            if job.sendTried, let from = job.anchor, try await api.has(cid: job.id, after: from) { return done(job) }
            if !job.sendTried { job.anchor = last }
            if job.deviceId != c.deviceId { forget(&job); job.deviceId = c.deviceId }
            job.error = nil
            job.stopped = false
            try ShareOutbox.save(job)

            var again = false
            while true {
                try await upload(&job, api, progress)
                job.sendTried = true
                try ShareOutbox.save(job)
                do { try await api.sendShare(job); break }
                catch let e as ApiError where e.status == 400 && !job.items.isEmpty && !again {
                    again = true                    // 電腦找不到先前上傳的附件（例如被清掉了）：重新上傳一次
                    forget(&job)
                }
            }
            return done(job)
        } catch {
            let (text, retry) = explain(error)
            if var j = ShareOutbox.load(id) { j.error = text; j.stopped = !retry; try? ShareOutbox.save(j) }
            return retry ? .waiting(text) : .failed(text)
        }
    }

    private static func done(_ job: ShareJob) -> Outcome {
        ShareOutbox.remove(job.id)
        ShareReminder.cancel(job.id)
        return .sent
    }
    private static func forget(_ job: inout ShareJob) {
        for i in job.items.indices { job.items[i].fileId = nil; job.items[i].uploadId = nil; job.items[i].sent = 0 }
    }

    private static func upload(_ job: inout ShareJob, _ api: Api, _ progress: @Sendable (Double) -> Void) async throws {
        let total = Double(max(1, job.items.reduce(0) { $0 + $1.size }))
        for i in job.items.indices where job.items[i].fileId == nil {
            let item = job.items[i]
            let before = Double(job.items.filter { $0.fileId != nil }.reduce(0) { $0 + $1.size })
            let h: FileHandle
            do { h = try FileHandle(forReadingFrom: try ShareOutbox.fileURL(job, item)) }
            catch { throw ApiError(message: "手機裡找不到「\(item.name)」了，請重新分享。", status: 410) }
            defer { try? h.close() }
            var uid = item.uploadId ?? newUploadId(), off = item.uploadId == nil ? 0 : item.sent
            var fixes = 0
            while job.items[i].fileId == nil {
                try Task.checkCancellation()
                job.items[i].uploadId = uid
                job.items[i].sent = off
                try ShareOutbox.save(job)
                try h.seek(toOffset: UInt64(off))
                guard let part = try h.read(upToCount: chunk), !part.isEmpty else { throw ApiError(message: "「\(item.name)」讀不完整，請重新分享。", status: 410) }
                let path = "/phone/upload?id=\(uid)&offset=\(off)&total=\(item.size)&name=\(Api.enc(item.name))"
                do {
                    let r = try JSONDecoder().decode(UploadReply.self, from: try await api.request("POST", path, body: part, json: false, timeout: 120))
                    off += part.count
                    job.items[i].sent = off
                    if let f = r.fileId { job.items[i].fileId = f }
                    try ShareOutbox.save(job)
                    ShareOutbox.touchLease(job.id)
                    ShareReminder.schedule(job)
                    progress(min(1, (before + Double(off)) / total))
                } catch let e as ApiError where e.status == 409 && fixes < 5 {
                    fixes += 1
                    // 上次那一段其實有到：從電腦說的地方接著傳。電腦不記得這個上傳了（重開過）：換編號從頭傳。
                    if let got = e.got, got > 0, got < item.size, got != off { off = got } else { uid = newUploadId(); off = 0 }
                }
            }
        }
    }
    private struct UploadReply: Decodable { let got: Int; let fileId: String? }
    private static func newUploadId() -> String { "s" + UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(24) }

    // 錯誤說明、要不要自動重試
    static func explain(_ error: Error) -> (String, Bool) {
        if error is CancellationError || (error as? URLError)?.code == .cancelled { return ("傳到一半先停下來了", true) }
        if let u = error as? URLError {
            switch u.code {
            case .notConnectedToInternet, .dataNotAllowed, .internationalRoamingOff: return ("手機沒有網路", true)
            case .timedOut: return ("連線太久沒有回應", true)
            default: return ("連不上電腦，電腦可能關機或離線", true)
            }
        }
        if let a = error as? ApiError {
            if a.status == 401 { return (a.message, false) }
            if a.status == 0 || a.status == 408 || a.status == 429 || a.status >= 500 { return ("連不上電腦，電腦可能關機或離線", true) }
            return (a.message, false)
        }
        if error is KeyStore.Failure { return ("這裡讀不到配對的金鑰，打開小桌 App 就會接著送", true) }
        return ("暫時送不出去，打開小桌 App 會再試一次（\((error as NSError).domain) \((error as NSError).code)）", true)
    }
}

extension Api {
    private struct Me: Decodable { let last: Int }
    // 連得到、配對還有效才開始傳大檔
    func last() async throws -> Int { try JSONDecoder().decode(Me.self, from: try await request("GET", "/phone/me", timeout: 15)).last }

    private struct Page: Decodable { struct M: Decodable { let seq: Int; let cid: String? }; let messages: [M]; let more: Bool }
    // 上次送出後沒等到回應：先看電腦的收件匣裡有沒有這個編號，有就不再送。
    func has(cid: String, after: Int) async throws -> Bool {
        var from = after
        while true {
            let p = try JSONDecoder().decode(Page.self, from: try await request("GET", "/phone/sync?after=\(from)&limit=300", timeout: 30))
            if p.messages.contains(where: { $0.cid == cid }) { return true }
            guard p.more, let l = p.messages.last?.seq, l > from else { return false }
            from = l
        }
    }

    func sendShare(_ job: ShareJob) async throws {
        let body: [String: Any] = ["cid": job.id, "text": job.text, "share": true,
                                   "files": job.items.map { ["id": $0.fileId ?? "", "kind": $0.kind] }]
        try await request("POST", "/phone/send", body: try JSONSerialization.data(withJSONObject: body), timeout: 30)
    }
}

// 小視窗被關掉或一直連不上時，過一會兒跳一則通知提醒（送到了就取消）。沒有允許通知就不會跳，但東西一樣留在 App 裡。
enum ShareReminder {
    static func schedule(_ job: ShareJob) {
        let c = UNMutableNotificationContent()
        c.title = "分享還沒送到小桌"
        c.body = "\(job.summary)還留在手機裡，打開小桌就會接著送。"
        c.sound = .default
        c.userInfo = ["kind": "share", "computerId": job.computerId]
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "share-" + job.id, content: c, trigger: UNTimeIntervalNotificationTrigger(timeInterval: 90, repeats: false)))
    }
    static func cancel(_ id: String) {
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: ["share-" + id])
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: ["share-" + id])
    }
}
