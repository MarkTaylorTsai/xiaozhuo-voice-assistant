import Foundation
import Observation
import UIKit
import UserNotifications

private let support: URL = {
    let u = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
    return u
}()

// 整個 App：配對過的電腦清單、推播權杖、從網址來的配對請求。
@MainActor @Observable final class AppModel {
    static let shared = AppModel()
    var computers: [ComputerModel] = []
    var pairRequest: PairLink?
    var path: [String] = []
    var pushToken: String?
    var active = false

    private var file: URL { support.appendingPathComponent("computers.json") }

    init() {
        if let d = try? Data(contentsOf: file), let list = try? JSONDecoder().decode([Computer].self, from: d) {
            computers = list.map { ComputerModel($0) }
        }
        // 給分享延伸功能用的副本（從舊版更新上來時，第一次打開就在這裡補上）
        for c in computers { KeyStore.share(tag: c.id) }
        SharedComputers.save(computers.map(\.info))
    }

    func save() {
        if let d = try? JSONEncoder().encode(computers.map(\.info)) { try? d.write(to: file, options: .atomic) }
        SharedComputers.save(computers.map(\.info))
    }

    func find(_ id: String) -> ComputerModel? { computers.first { $0.id == id } }

    func setActive(_ on: Bool) {
        active = on
        for c in computers { on ? c.wake() : c.sleep() }
        if on {
            UNUserNotificationCenter.current().setBadgeCount(0)
            if !computers.isEmpty { registerPush() }
            ShareQueue.shared.drain()
        }
    }

    func handle(url: URL) {
        if let p = PairLink(url) { pairRequest = p; return }
        #if DEBUG
        Debug.handle(url, self)
        #endif
    }

    // 配對：產生金鑰（Secure Enclave）→ 把公鑰和配對碼交給電腦 → 記下電腦給的裝置編號。
    func pair(_ link: PairLink, deviceName: String) async throws -> ComputerModel {
        let tag = UUID().uuidString
        let pub = try KeyStore.create(tag: tag)
        do {
            let r = try await Api.pair(base: link.url, code: link.code, name: deviceName, key: pub)
            for old in computers where old.info.computerId == r.computerId { old.sleep(); KeyStore.delete(tag: old.id); old.dropCache() }
            computers.removeAll { $0.info.computerId == r.computerId }
            let c = ComputerModel(Computer(id: tag, computerId: r.computerId, name: r.computer, baseURL: link.url, deviceId: r.deviceId, lastSeq: 0, lastRead: r.last))
            computers.append(c)
            save()
            if active { c.wake() }
            registerPush()
            ShareQueue.shared.drain(all: true)     // 配對失效時留下來的分享，重新配對後再送一次
            return c
        } catch {
            KeyStore.delete(tag: tag)
            throw error
        }
    }

    // 取消配對：先告訴電腦（連不上也照樣在手機這邊刪掉），再刪金鑰和聊天紀錄。
    func remove(_ c: ComputerModel) async {
        c.sleep()
        try? await c.api.unpair()
        KeyStore.delete(tag: c.id)
        c.dropCache()
        computers.removeAll { $0.id == c.id }
        path.removeAll { $0 == c.id }
        save()
    }

    func registerPush() {
        #if DEBUG && targetEnvironment(simulator)
        return      // 模擬器收不到推播；畫面測試時也不要跳「允許通知」
        #endif
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { ok, _ in
            if ok { DispatchQueue.main.async { UIApplication.shared.registerForRemoteNotifications() } }
        }
    }
    func setPushToken(_ hex: String) {
        pushToken = hex
        for c in computers { c.sendPushToken(hex) }
    }
    func open(computerId: String?) {
        guard let c = computers.first(where: { $0.info.computerId == computerId }) ?? computers.first else { return }
        path = [c.id]
    }
}

// 一台電腦：聊天紀錄、還沒送到的訊息、即時連線、通話。
@MainActor @Observable final class ComputerModel: Identifiable {
    var info: Computer
    var messages: [Message] = []
    var pending: [Pending] = []
    var conn: Conn = .offline
    var typingUntil: Date?
    var lastError: String?
    var call: CallSession?
    var loading: Set<String> = []          // 正在下載的檔案
    var pushSentFor: String?
    var board: TaskBoard?                  // 背景工作清單（電腦推過來，或手動重新整理）
    var tasksSupported = true              // 電腦的小桌太舊、沒有這個功能時是 false
    var tasksError: String?
    var netWaiting = false                 // 電腦那邊連不上伺服器、正在等網路重連（不是失敗）
    let api: Api
    private var socket: URLSessionWebSocketTask?
    private var awake = false
    private var retry = 0
    private var syncing = false

    nonisolated var id: String { _id }
    private let _id: String

    init(_ c: Computer) {
        info = c
        _id = c.id
        api = Api(base: c.baseURL, deviceId: c.deviceId, keyTag: c.id)
        loadCache()
    }

    var unread: Int { messages.filter { !$0.mine && $0.seq > info.lastRead }.count }
    var typing: Bool { (typingUntil ?? .distantPast) > Date() }
    var runningTasks: Int { board?.running ?? 0 }
    var lastQuick: [String] {
        guard let m = messages.last, !m.mine, let q = m.quick, !q.isEmpty else { return [] }
        return q
    }

    // ── 存聊天紀錄（最近 800 則） ─────────────────────────────
    private var cacheFile: URL { support.appendingPathComponent("messages-\(_id).json") }
    private func loadCache() {
        if let d = try? Data(contentsOf: cacheFile), let m = try? JSONDecoder().decode([Message].self, from: d) { messages = m }
    }
    func saveCache() {
        if let d = try? JSONEncoder().encode(Array(messages.suffix(800))) { try? d.write(to: cacheFile, options: .atomic) }
    }
    func dropCache() { try? FileManager.default.removeItem(at: cacheFile) }

    // ── 連線 ───────────────────────────────────────────────
    func wake() {
        awake = true
        connect()
        Task { await sync() }
        Task { await refreshTasks() }
        Task { await Extras.shared.refresh(self) }
    }
    func sleep() {
        awake = false
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        conn = .offline
        saveCache()
    }

    private func connect() {
        guard awake, socket == nil else { return }
        conn = .connecting
        guard let t = try? api.socket("/phone/live") else { conn = .offline; return }
        socket = t
        t.resume()
        receive(t)
    }

    private func receive(_ t: URLSessionWebSocketTask) {
        t.receive { [weak self] result in
            Task { @MainActor in
                guard let self, self.socket === t else { return }
                switch result {
                case .success(.string(let s)):
                    self.event(Data(s.utf8))
                    self.receive(t)
                case .success(.data(let d)):
                    self.event(d)
                    self.receive(t)
                case .failure:
                    self.dropped(t)
                @unknown default:
                    self.receive(t)
                }
            }
        }
    }

    private struct Event: Decodable { let type: String; let message: Message?; let seconds: Double?; let last: Int?; let state: String? }
    private func event(_ d: Data) {
        guard let e = try? JSONDecoder().decode(Event.self, from: d) else { return }
        switch e.type {
        case "hello":
            conn = .online
            retry = 0
            lastError = nil
            if let last = e.last, last > info.lastSeq { Task { await sync() } }
            Task { await refreshTasks() }
            Task { await Extras.shared.refreshCreds(self) }     // 斷線期間表單可能多了、在別處填好了
            netWaiting = false                 // 電腦還在等的話，接著會再收到一則 status
            resendWaiting()
            ShareQueue.shared.drain()
        case "message":
            if let m = e.message { merge([m]) }
        case "tasks":
            if let b = try? JSONDecoder().decode(TaskBoard.self, from: d) { board = b; tasksSupported = true; tasksError = nil }
        case "typing":
            typingUntil = Date().addingTimeInterval(min(60, e.seconds ?? 60))
        case "status":
            netWaiting = e.state == "reconnecting"
        default:
            Extras.shared.liveEvent(self, e.type, d)        // 新功能的事件（例如小工具摘要）
        }
    }

    private func dropped(_ t: URLSessionWebSocketTask) {
        if socket === t { socket = nil }
        conn = .offline
        guard awake else { return }
        retry += 1
        let wait = min(30.0, pow(2.0, Double(min(retry, 5))))
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(wait * 1e9))
            await MainActor.run { self?.connect() }
        }
    }

    func reconnectNow() { retry = 0; socket?.cancel(); socket = nil; connect(); Task { await sync() } }

    func sync() async {
        guard !syncing else { return }
        syncing = true
        defer { syncing = false }
        do {
            var more = true
            while more {
                let r = try await api.sync(after: info.lastSeq)
                if r.computer != info.name { info.name = r.computer; AppModel.shared.save() }
                merge(r.messages)
                if r.last > info.lastSeq, r.messages.isEmpty { info.lastSeq = r.last }
                more = r.more
            }
            lastError = nil
        } catch {
            lastError = (error as? ApiError)?.message ?? error.localizedDescription
            if (error as? ApiError)?.status == 401 { lastError = "電腦不認得這支手機了（可能已經取消配對），請重新配對。" }
        }
    }

    func merge(_ ms: [Message]) {
        guard !ms.isEmpty else { return }
        var have = Set(messages.map(\.seq))
        for m in ms where !have.contains(m.seq) { messages.append(m); have.insert(m.seq) }
        messages.sort { $0.seq < $1.seq }
        let cids = Set(ms.compactMap(\.cid))
        pending.removeAll { cids.contains($0.id) }
        if ms.contains(where: { !$0.mine }) { typingUntil = nil }
        if let top = ms.map(\.seq).max(), top > info.lastSeq { info.lastSeq = top }
        if AppModel.shared.path.last == id { info.lastRead = info.lastSeq }
        AppModel.shared.save()
        saveCache()
        for m in ms where !m.mine { for f in m.files ?? [] where f.isImage && f.size < 15_000_000 { Task { _ = try? await fetch(f) } } }
    }

    // ── 背景工作 ─────────────────────────────────────────────
    func refreshTasks() async {
        do {
            board = try await api.tasks()
            tasksSupported = true
            tasksError = nil
        } catch {
            let status = (error as? ApiError)?.status ?? 0
            if status == 404 { tasksSupported = false; board = nil; return }
            tasksError = status == 401 ? "電腦不認得這支手機了，請重新配對。" : "讀不到工作清單：" + ((error as? ApiError)?.message ?? error.localizedDescription)
        }
    }

    func markRead() {
        if info.lastRead != info.lastSeq { info.lastRead = info.lastSeq; AppModel.shared.save() }
    }

    // ── 傳送 ───────────────────────────────────────────────
    func send(text: String, files: [LocalFile] = [], replyTo: ReplyRef? = nil) {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty || !files.isEmpty else { return }
        let p = Pending(id: "c" + UUID().uuidString, text: t, files: files, replyTo: replyTo)
        pending.append(p)
        Task { await deliver(p.id) }
    }

    func retrySend(_ id: String) {
        guard let i = pending.firstIndex(where: { $0.id == id }) else { return }
        pending[i].state = .sending
        Task { await deliver(id) }
    }
    func discard(_ id: String) { pending.removeAll { $0.id == id } }

    // 斷線自動重連：網路斷了沒送出去的訊息，等網路回來自動重送（電腦用訊息編號擋重複，不會收到兩次）。
    // 指數退避 5、10、20、40…秒，最多 5 分鐘一次，撐 35 分鐘以上才算沒送出。
    static let resendFor: TimeInterval = 35 * 60
    private static func isNetwork(_ error: Error) -> Bool {
        if error is URLError { return true }
        if let a = error as? ApiError { return a.status == 408 || a.status == 429 || a.status >= 500 }
        return false
    }
    private func resendWaiting() {
        for p in pending where p.state == .waiting { retrySend(p.id) }
    }
    private func waitAndResend(_ id: String) {
        guard let i = pending.firstIndex(where: { $0.id == id }) else { return }
        pending[i].tries += 1
        pending[i].state = .waiting
        let wait = min(300.0, 5.0 * pow(2.0, Double(min(pending[i].tries - 1, 6))))
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(wait * 1e9))
            await MainActor.run {
                guard let self, let p = self.pending.first(where: { $0.id == id }), p.state == .waiting else { return }
                self.retrySend(id)
            }
        }
    }

    private func deliver(_ id: String) async {
        guard let p = pending.first(where: { $0.id == id }) else { return }
        do {
            var refs: [(String, String)] = []
            let total = Double(max(1, p.files.count))
            for (i, f) in p.files.enumerated() {
                let fid = try await api.upload(f.url, name: f.name) { [weak self] frac in
                    Task { @MainActor in
                        guard let self, let j = self.pending.firstIndex(where: { $0.id == id }) else { return }
                        self.pending[j].progress = (Double(i) + frac) / total
                    }
                }
                refs.append((fid, f.kind))
            }
            _ = try await api.send(cid: id, text: p.text, files: refs, replyTo: p.replyTo)
            for f in p.files where f.url.path.contains("/tmp/") || f.url.path.contains("/Outbox/") { try? FileManager.default.removeItem(at: f.url) }
            if conn != .online { await sync() }
        } catch {
            if let j = pending.firstIndex(where: { $0.id == id }) {
                if Self.isNetwork(error), Date().timeIntervalSince(pending[j].at) < Self.resendFor { waitAndResend(id); return }
                pending[j].state = .failed((error as? ApiError)?.message ?? error.localizedDescription)
            }
        }
    }

    // ── 檔案 ───────────────────────────────────────────────
    func isCached(_ f: FileRef) -> Bool { FileManager.default.fileExists(atPath: Api.cached(f).path) }
    func fetch(_ f: FileRef) async throws -> URL {
        if isCached(f) { return Api.cached(f) }
        loading.insert(f.id)
        defer { loading.remove(f.id) }
        return try await api.download(f)
    }

    func sendPushToken(_ hex: String) {
        guard pushSentFor != hex else { return }
        Task {
            do { try await api.pushToken(hex); pushSentFor = hex } catch {}
        }
    }

    // ── 通話 ───────────────────────────────────────────────
    func startCall() {
        guard call == nil else { return }
        let s = CallSession(api: api, name: info.name)
        call = s
        s.onEnd = { [weak self] in self?.call = nil; Task { await self?.sync() } }
        s.start()
    }
}
