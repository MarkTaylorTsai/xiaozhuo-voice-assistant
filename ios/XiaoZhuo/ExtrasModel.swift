import Foundation
import Observation
import UIKit
import WidgetKit

// 新加的分頁（待辦事項〔含需要你決定〕、主機狀態、更多）用的資料。每台電腦一份，key 是 ComputerModel.id。
enum AppTab: Hashable { case chats, reviews, inbox, hosts, more }     // inbox = 「待辦事項」分頁（原本的待你決定）

// 從推播點進來，要打開哪一件待驗收。
struct ReviewRef: Hashable, Identifiable {
    let computer: String
    let id: String
}

// 從推播或小工具點進來，要打開哪一張晨間簡報。
struct BriefingRef: Hashable, Identifiable {
    let computer: String
    let day: String
    var id: String { computer + day }
}

@MainActor @Observable final class Extras {
    static let shared = Extras()

    var tab: AppTab = .chats
    var inbox: [String: InboxList] = [:]
    var todos: [String: TodoList] = [:]
    var creds: [String: CredList] = [:]          // 代填帳密：要你填的表單、已存的名稱（CredsView.swift）
    var hosts: [String: HostBoard] = [:]
    var reviews: [String: ReviewList] = [:]
    var openReview: ReviewRef?
    var credFocus: CredFocus?                    // 對話要捲到哪一張帳密卡片
    // 比較晚問的先回來時，舊的那份不要蓋上去
    @ObservationIgnored private var credAsk = 0
    @ObservationIgnored private var credGot: [String: Int] = [:]
    var errors: [String: String] = [:]          // "inbox|<電腦>"、"hosts|<電腦>" → 錯誤說明
    var missing: Set<String> = []               // 電腦的小桌太舊、沒有這個功能："inbox|<電腦>" 等
    var openBriefing: BriefingRef?
    var hostsComputer: String?                  // 主機狀態看哪一台

    var pendingCount: Int { inbox.values.reduce(0) { $0 + $1.open } }
    var todoCount: Int { todos.values.reduce(0) { $0 + $1.open.count } }        // 還沒完成的待辦
    var credCount: Int { creds.values.reduce(0) { $0 + $1.requests.count } }    // 等你填的帳密表單
    var reviewCount: Int { reviews.values.reduce(0) { $0 + $1.pending } }     // 待驗收（不含修改中）
    var hostsBad: Int { hosts.values.map(\.summary.bad).max() ?? 0 }

    // 偏好的那台：名稱有 Windows 的，沒有就第一台。
    func preferred(_ list: [ComputerModel]) -> ComputerModel? {
        list.first { $0.info.name.localizedCaseInsensitiveContains("Windows") } ?? list.first
    }
    func supports(_ feature: String, _ c: ComputerModel) -> Bool { !missing.contains(feature + "|" + c.id) }

    static func message(_ e: Error) -> String {
        if let a = e as? ApiError {
            if a.status == 404 { return "這台電腦的小桌還沒更新，沒有這個功能" }
            if a.status == 401 { return "電腦不認得這支手機了，請重新配對" }
            return a.message
        }
        return e.localizedDescription
    }
    private func failed(_ feature: String, _ c: ComputerModel, _ e: Error) {
        if (e as? ApiError)?.status == 404 { missing.insert(feature + "|" + c.id); errors[feature + "|" + c.id] = nil; return }
        errors[feature + "|" + c.id] = Extras.message(e)
    }

    // ── 重新整理 ───────────────────────────────────────────
    func refresh(_ c: ComputerModel) async {
        async let a: Void = refreshInbox(c)
        async let b: Void = refreshHosts(c)
        async let s: Void = refreshSummary(c)
        async let r: Void = refreshReviews(c)
        async let t: Void = refreshTodos(c)
        async let k: Void = refreshCreds(c)
        _ = await (a, b, s, r, t, k)
    }
    func refreshAll() async { for c in AppModel.shared.computers { await refresh(c) } }

    func refreshInbox(_ c: ComputerModel) async {
        do { inbox[c.id] = try await c.api.inbox(); errors["inbox|" + c.id] = nil; missing.remove("inbox|" + c.id) }
        catch { failed("inbox", c, error) }
    }
    func refreshTodos(_ c: ComputerModel) async {
        do { todos[c.id] = try await c.api.todos(); errors["todos|" + c.id] = nil; missing.remove("todos|" + c.id) }
        catch { failed("todos", c, error) }
    }
    func refreshCreds(_ c: ComputerModel) async {
        credAsk += 1
        let n = credAsk
        do {
            let l = try await c.api.creds()
            guard n > credGot[c.id] ?? 0 else { return }
            credGot[c.id] = n
            creds[c.id] = l; errors["creds|" + c.id] = nil; missing.remove("creds|" + c.id)
        } catch { failed("creds", c, error) }
    }
    // 打開那台電腦的對話，捲到這張帳密卡片。
    func showCred(_ c: ComputerModel, _ id: String) {
        tab = .chats
        if AppModel.shared.path != [c.id] { AppModel.shared.path = [c.id] }
        credFocus = CredFocus(computer: c.id, id: id)
    }
    func refreshReviews(_ c: ComputerModel) async {
        do { reviews[c.id] = try await c.api.reviews(); errors["reviews|" + c.id] = nil; missing.remove("reviews|" + c.id) }
        catch { failed("reviews", c, error) }
    }
    func refreshHosts(_ c: ComputerModel, now: Bool = false) async {
        do { hosts[c.id] = try await (now ? c.api.hostsCheck() : c.api.hosts()); errors["hosts|" + c.id] = nil; missing.remove("hosts|" + c.id) }
        catch { failed("hosts", c, error) }
    }
    func refreshSummary(_ c: ComputerModel) async {
        guard let s = try? await c.api.summary() else { return }
        apply(summary: s, from: c)
    }

    // A：回覆。成功回傳電腦的說明，失敗丟出錯誤。
    func reply(_ c: ComputerModel, _ item: InboxItem, action: String, text: String = "") async throws -> String {
        let r = try await c.api.reply(item.id, action: action, text: text)
        await refreshInbox(c)
        return r.message
    }

    // ── 小工具 ─────────────────────────────────────────────
    func apply(summary s: ComputerSummary, from c: ComputerModel) {
        var snap = SharedStore.load()
        let g = ComputerGlance(computerId: c.info.computerId, name: c.info.name, running: s.running, runningTitles: s.runningTitles,
                               pending: s.pending, pendingTitles: s.pendingTitles, hostsTotal: s.hosts.total, hostsBad: s.hosts.bad,
                               hostsText: s.hosts.text, badNames: s.hosts.badNames, owner: s.hosts.owner, at: Date())
        snap.computers.removeAll { $0.computerId == g.computerId }
        let known = Set(AppModel.shared.computers.map(\.info.computerId))
        snap.computers.removeAll { !known.contains($0.computerId) }          // 取消配對的電腦不算
        snap.computers.append(g)
        snap.computers.sort { $0.name < $1.name }
        snap.updated = Date()
        SharedStore.save(snap)
        WidgetCenter.shared.reloadAllTimelines()
        if let l = inbox[c.id], l.open != s.pending { Task { await refreshInbox(c) } }
    }
    // 背景推播帶來的摘要（App 不在前景時）：找到是哪台電腦，更新小工具。
    func apply(push info: [AnyHashable: Any]) {
        guard let cid = info["computerId"] as? String, let c = AppModel.shared.computers.first(where: { $0.info.computerId == cid }),
              let raw = info["summary"], let d = try? JSONSerialization.data(withJSONObject: raw),
              let s = try? JSONDecoder().decode(ComputerSummary.self, from: d) else { return }
        apply(summary: s, from: c)
    }

    // 即時連線送來的事件（Store.swift 不認得的種類轉到這裡）。
    func liveEvent(_ c: ComputerModel, _ type: String, _ d: Data) {
        struct E: Decodable { let summary: ComputerSummary? }
        if type == "summary", let s = (try? JSONDecoder().decode(E.self, from: d))?.summary { apply(summary: s, from: c) }
        if type == "creds" { Task { await refreshCreds(c) } }              // 帳密表單有變化（事件裡沒有內容）
        if type == "reviews" { Task { await refreshReviews(c) } }          // 待驗收有變化（新的一件、改好了、通過）
    }

    // ── 推播、小工具點進來 ─────────────────────────────────
    // 回傳 true 表示認得（不是聊天訊息的推播）。
    @discardableResult
    func open(push info: [AnyHashable: Any]) -> Bool {
        let kind = info["kind"] as? String ?? ""
        let cid = info["computerId"] as? String
        let c = AppModel.shared.computers.first { $0.info.computerId == cid }
        switch kind {
        case "review":
            tab = .reviews
            if let c {
                Task { await refreshReviews(c) }
                if let id = info["id"] as? String, !id.isEmpty { openReview = ReviewRef(computer: c.id, id: id) }
            }
        case "inbox", "todos":
            tab = .inbox
            if let c { Task { await refreshInbox(c); await refreshTodos(c) } }
        case "creds":
            tab = .chats
            if let c { showCred(c, info["id"] as? String ?? ""); Task { await refreshCreds(c) } }
        case "hosts":
            tab = .hosts
            if let c { hostsComputer = c.id; Task { await refreshHosts(c) } }
        case "briefing":
            tab = .more
            if let c { openBriefing = BriefingRef(computer: c.id, day: info["id"] as? String ?? "") }
        default:
            return false
        }
        return true
    }
    // xiaozhuoapp://tab/inbox、/hosts、/more、/briefing
    func handle(url: URL) -> Bool {
        guard url.scheme == "xiaozhuoapp", url.host == "tab" else { return false }
        switch url.path {
        case "/reviews": tab = .reviews
        case "/inbox": tab = .inbox
        case "/hosts": tab = .hosts
        case "/briefing":
            tab = .more
            if let c = preferred(AppModel.shared.computers) { openBriefing = BriefingRef(computer: c.id, day: "") }
        case "/more": tab = .more
        default: tab = .chats
        }
        return true
    }
}
