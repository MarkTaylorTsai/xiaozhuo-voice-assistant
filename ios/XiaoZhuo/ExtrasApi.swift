import Foundation

// 電腦上 phone-extras.mjs 的新 API（待你決定、晨間簡報、主機狀態、遠端看螢幕、問小桌、小工具摘要、即時動態）。
// 一樣每個請求都簽章；舊版的電腦沒有這些功能會回 404。

// ── A. 待你決定 ──────────────────────────────────────────────
struct InboxItem: Codable, Hashable, Identifiable {
    let id: String
    let kind: String              // consent：要你同意的一步；patrol：專案巡檢要你決定的事
    let title: String
    var background: String?
    var detail: String?
    var source: String?
    let at: Double
    let status: String            // open / answered / closed / expired
    var statusText: String?
    var answer: String?
    var answerText: String?
    var doneAt: Double?
    var why: String?

    var open: Bool { status == "open" }
    var date: Date { Date(timeIntervalSince1970: at / 1000) }
    var symbol: String {
        switch status {
        case "open": return "questionmark.bubble"
        case "answered": return answer == "yes" ? "hand.thumbsup" : answer == "no" ? "hand.thumbsdown" : "text.bubble"
        case "expired": return "clock.badge.xmark"
        default: return "checkmark.circle"
        }
    }
    var answerLabel: String {
        switch answer {
        case "yes": return "你回了：同意"
        case "no": return "你回了：不同意"
        case "text": return "你回了：\(answerText ?? "")"
        default: return statusText ?? ""
        }
    }
}

struct InboxList: Codable, Hashable {
    let now: Double
    let open: Int
    let items: [InboxItem]
}

// ── B. 晨間簡報 ──────────────────────────────────────────────
struct BriefingLine: Codable, Hashable {
    let text: String
    var icon: String?
    var url: String?
    var warn: Bool?
}
struct BriefingSection: Codable, Hashable, Identifiable {
    let key: String
    let title: String
    var count: Int?
    let lines: [BriefingLine]
    var id: String { key }
}
struct BriefingCard: Codable, Hashable, Identifiable {
    let id: String
    let at: Double
    let title: String
    let summary: String
    let sections: [BriefingSection]
    let speech: String
    var full: String?
    var night: String?
    var missing: [String]?
    var date: Date { Date(timeIntervalSince1970: at / 1000) }
}
struct BriefingSettings: Codable, Hashable { var at: String; var enabled: Bool }
struct BriefingResult: Codable { let settings: BriefingSettings; var preview: Bool?; let card: BriefingCard }
struct BriefingIndex: Codable {
    struct Entry: Codable, Hashable, Identifiable { let id: String; let at: Double; let title: String; let summary: String }
    let settings: BriefingSettings
    let cards: [Entry]
}

// ── C. 主機狀態 ──────────────────────────────────────────────
struct HostDetail: Codable, Hashable { let label: String; let value: String; var ok: Bool? }
struct HostCheck: Codable, Hashable, Identifiable {
    let id: String
    let name: String
    let group: String
    let text: String
    let details: [HostDetail]
    let state: String             // ok / bad
    var since: Double?
    var flaky: Bool?
    var statusText: String?
    var bad: Bool { state == "bad" }
    var symbol: String { bad ? "xmark.octagon.fill" : flaky == true ? "exclamationmark.circle" : "checkmark.circle.fill" }
    var label: String { statusText ?? (bad ? "異常" : "正常") }
}
struct HostOwner: Codable, Hashable { let lent: Bool; let who: String; let until: Double; let text: String; let schedule: String }
struct HostSummary: Codable, Hashable { let total: Int; let ok: Int; let bad: Int; let text: String }
struct HostBoard: Codable, Hashable {
    let at: Double
    let minutes: Int
    let owner: HostOwner
    let summary: HostSummary
    let checks: [HostCheck]
    var note: String?
    var date: Date { Date(timeIntervalSince1970: at / 1000) }
}

// ── D. 遠端看螢幕 ────────────────────────────────────────────
struct ScreenUser: Codable, Hashable { let active: Bool; var idleSeconds: Int?; let locked: Bool; let text: String }
struct ScreenShot: Codable, Hashable {
    var total: Int?
    var display: Int?
    var width: Double?
    var height: Double?
    var jpeg: String?
    var at: Double?
    var user: ScreenUser?
    var done: String?
    var error: String?
    var userActive: Bool?
    var blocked: Bool?
}

// ── E. 小工具摘要 ────────────────────────────────────────────
struct ComputerSummary: Codable, Hashable {
    struct Hosts: Codable, Hashable { let total: Int; let bad: Int; let ok: Int; let text: String; let badNames: [String]; let owner: String }
    let computer: String
    let at: Double
    let running: Int
    let runningTitles: [String]
    let pending: Int
    let pendingTitles: [String]
    let hosts: Hosts
}

// ── F. 問小桌 ─────────────────────────────────────────────
struct AskResult: Codable { let seq: Int; let answered: Bool; let reply: String }

extension Api {
    // 跟 request 一樣簽章，但不把 4xx 當成例外：遠端螢幕要看 409（電腦前有人）的內容。
    func raw(_ method: String, _ path: String, body: Data? = nil, timeout: TimeInterval = 30) async throws -> (Data, Int) {
        guard let url = URL(string: base + path) else { throw ApiError(message: "網址不對") }
        var r = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        r.httpMethod = method
        let b = body ?? Data()
        if method != "GET" { r.httpBody = b; r.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        r.setValue(try auth(method, path, b), forHTTPHeaderField: "XiaoZhuo-Auth")
        let (d, resp) = try await URLSession.shared.data(for: r)
        return (d, (resp as? HTTPURLResponse)?.statusCode ?? 0)
    }

    private func post(_ path: String, _ obj: [String: Any], timeout: TimeInterval = 30) async throws -> Data {
        try await request("POST", path, body: try JSONSerialization.data(withJSONObject: obj), timeout: timeout)
    }
    private func get<T: Decodable>(_ path: String, _ type: T.Type, timeout: TimeInterval = 20) async throws -> T {
        try JSONDecoder().decode(T.self, from: try await request("GET", path, timeout: timeout))
    }

    // A
    func inbox() async throws -> InboxList { try await get("/phone/inbox", InboxList.self) }
    struct ReplyResult: Decodable { let ok: Bool; let message: String; var open: Int? }
    func reply(_ id: String, action: String, text: String = "") async throws -> ReplyResult {
        try JSONDecoder().decode(ReplyResult.self, from: try await post("/phone/inbox/\(Api.enc(id))/reply", ["action": action, "text": text]))
    }

    // B
    func briefing() async throws -> BriefingResult { try await get("/phone/briefing", BriefingResult.self) }
    func briefing(day: String) async throws -> BriefingResult { try await get("/phone/briefing/" + Api.enc(day), BriefingResult.self) }
    func briefingList() async throws -> BriefingIndex { try await get("/phone/briefing/list", BriefingIndex.self) }
    func briefingNow(push: Bool = false) async throws -> BriefingResult {
        try JSONDecoder().decode(BriefingResult.self, from: try await post("/phone/briefing/now", ["push": push], timeout: 40))
    }
    private struct SettingsResult: Decodable { let settings: BriefingSettings }
    func briefingSettings(at: String? = nil, enabled: Bool? = nil) async throws -> BriefingSettings {
        var o: [String: Any] = [:]
        if let at { o["at"] = at }
        if let enabled { o["enabled"] = enabled }
        return try JSONDecoder().decode(SettingsResult.self, from: try await post("/phone/briefing/settings", o)).settings
    }

    // C
    func hosts() async throws -> HostBoard { try await get("/phone/hosts", HostBoard.self) }
    func hostsCheck() async throws -> HostBoard {
        try JSONDecoder().decode(HostBoard.self, from: try await post("/phone/hosts/check", [:], timeout: 90))
    }

    // D：回傳 (結果, HTTP 狀態)。409 時 userActive / blocked 說明為什麼擋下來。
    func screen(display: Int) async throws -> (ScreenShot, Int) {
        let (d, code) = try await raw("GET", "/phone/screen?display=\(display)", timeout: 30)
        return (try JSONDecoder().decode(ScreenShot.self, from: d), code)
    }
    func screenAction(_ kind: String, _ obj: [String: Any]) async throws -> (ScreenShot, Int) {
        let (d, code) = try await raw("POST", "/phone/screen/" + kind, body: try JSONSerialization.data(withJSONObject: obj), timeout: 30)
        return (try JSONDecoder().decode(ScreenShot.self, from: d), code)
    }

    // E
    func summary() async throws -> ComputerSummary { try await get("/phone/summary", ComputerSummary.self, timeout: 15) }
    func activityToken(kind: String, token: String = "", task: String = "") async throws {
        _ = try await post("/phone/activity", ["kind": kind, "token": token, "task": task], timeout: 15)
    }

    // F
    func ask(_ text: String, wait: Int = 20) async throws -> AskResult {
        let cid = "s" + UUID().uuidString
        return try JSONDecoder().decode(AskResult.self, from: try await post("/phone/ask", ["text": text, "cid": cid, "wait": wait], timeout: TimeInterval(wait + 10)))
    }
}
