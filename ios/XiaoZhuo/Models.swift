import Foundation

// 跟電腦上 phone.mjs 的資料格式一樣。
struct FileRef: Codable, Hashable, Identifiable {
    let id: String
    let name: String
    let size: Int
    let mime: String?
    let kind: String?

    var isImage: Bool { kind == "image" || (mime ?? "").hasPrefix("image/") }
    var isVoice: Bool { kind == "voice" }
    var sizeText: String { ByteCountFormatter.string(fromByteCount: Int64(size), countStyle: .file) }
    var symbol: String {
        if isVoice { return "waveform" }
        if isImage { return "photo" }
        let m = mime ?? ""
        if m.hasPrefix("video/") { return "film" }
        if m.hasPrefix("audio/") { return "music.note" }
        if m == "application/pdf" { return "doc.richtext" }
        if m.contains("zip") { return "doc.zipper" }
        return "doc"
    }
}

// 右滑回覆引用的那則：seq 是原訊息編號（原訊息過期時可能沒有），text 是原文開頭。
struct ReplyRef: Codable, Hashable {
    var seq: Int?
    var from: String
    var text: String

    var mine: Bool { from == "me" }
    var who: String { mine ? "你" : "小桌" }
    var short: String {
        let t = text.replacingOccurrences(of: "\n", with: " ")
        return t.count > 60 ? String(t.prefix(60)) + "…" : t
    }
    init(seq: Int?, from: String, text: String) { self.seq = seq; self.from = from; self.text = text }
    init(_ m: Message) { self.init(seq: m.seq, from: m.from, text: String(m.preview.prefix(300))) }
}

struct Message: Codable, Hashable, Identifiable {
    var seq: Int
    var at: Double
    var from: String
    var text: String?
    var quick: [String]?
    var files: [FileRef]?
    var call: Bool?
    var cid: String?
    var replyTo: ReplyRef?

    var id: Int { seq }
    var mine: Bool { from == "me" }
    var date: Date { Date(timeIntervalSince1970: at / 1000) }
    var preview: String {
        if let t = text, !t.isEmpty { return t }
        if let f = files?.first { return f.isVoice ? "〔語音〕" : f.isImage ? "〔圖片〕" : "〔檔案〕\(f.name)" }
        return ""
    }
}

// 還沒送到的訊息。
struct LocalFile: Hashable {
    let url: URL
    let name: String
    let kind: String          // image / voice / file
}

struct Pending: Identifiable, Hashable {
    enum State: Hashable { case sending, waiting, failed(String) }   // waiting：網路斷了，等重連後自動重送
    let id: String            // cid
    var text: String
    var files: [LocalFile]
    var state: State = .sending
    var progress: Double = 0
    var at = Date()
    var tries = 0             // 網路斷線自動重送了幾次
    var replyTo: ReplyRef?    // 右滑回覆的那則
}

// 配對連結：xiaozhuoapp://pair?u=https://…&c=配對碼&n=電腦名稱
struct PairLink: Identifiable, Hashable {
    let url: String
    let code: String
    let name: String
    var id: String { url + code }
    var host: String { URL(string: url)?.host ?? url }

    init?(_ link: URL) {
        guard link.scheme == "xiaozhuoapp", link.host == "pair",
              let q = URLComponents(url: link, resolvingAgainstBaseURL: false)?.queryItems else { return nil }
        let get = { (k: String) in q.first { $0.name == k }?.value ?? "" }
        let u = get("u").trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
        guard let parsed = URL(string: u), let host = parsed.host, !host.isEmpty else { return nil }
        #if DEBUG
        let okScheme = parsed.scheme == "https" || (parsed.scheme == "http" && (host == "127.0.0.1" || host == "localhost"))
        #else
        let okScheme = parsed.scheme == "https"
        #endif
        let code = get("c").uppercased().filter { $0.isLetter || $0.isNumber }
        guard okScheme, code.count >= 6 else { return nil }
        self.url = u
        self.code = code
        self.name = get("n").isEmpty ? host : get("n")
    }
}

enum Conn { case offline, connecting, online }

// 斷線自動重連：手機自己斷網、或電腦那邊連不上伺服器時，畫面顯示這句，而不是直接失敗。
let waitingNetText = "等網路重連中"

// ── 背景工作（電腦上 phone-tasks.mjs 的 /phone/tasks） ─────────────────
struct TaskStep: Codable, Hashable {
    let at: Double
    let label: String
    var date: Date { Date(timeIntervalSince1970: at / 1000) }
}

struct WorkTask: Codable, Hashable, Identifiable {
    let key: String           // 這台的是 t12，派給另一台的是 p3
    let num: Int
    let place: String         // here：這台電腦自己做；peer：派給另一台
    var peer: String?
    let title: String
    let status: String        // running / done / failed / cancelled
    let started: Double
    let ended: Double
    let seconds: Int
    let steps: [TaskStep]
    var latest: String?
    var changes: Int?
    var from: String?
    var instructions: String?
    var result: String?
    var error: String?
    var waiting: String?      // 電腦在等網路重連（不是失敗）：「等網路重連中」
    var state: String?        // 跟 status 分開：外部助理交辦的工作停下來等對方回覆時是 needs_input（status 仍是 running）
    var question: String?     // 等回覆時在問什麼

    enum CodingKeys: String, CodingKey {
        case key, num = "id", place = "where", peer, title, status, started, ended, seconds, steps, latest, changes, from, instructions, result, error, waiting, state, question
    }

    var id: String { key }
    var running: Bool { status == "running" }
    // 畫面上顯示的狀態：進行中但在等網路時顯示「等網路重連中」。
    // 外部助理交辦的工作在等對方回覆時顯示「等回覆」。
    var shownStatus: String { running && state == "needs_input" ? "needs_input" : running && waiting != nil ? "waiting" : status }
    var startDate: Date { Date(timeIntervalSince1970: started / 1000) }
    // 花了多久：進行中的用現在的時間算，畫面才會一直跑。
    func elapsed(_ now: Date = Date()) -> Int {
        running ? max(0, Int(now.timeIntervalSince(startDate))) : seconds
    }
}

struct TaskBoard: Codable, Hashable {
    struct PeerInfo: Codable, Hashable { let name: String; let online: Bool }
    let computer: String
    let now: Double
    let running: Int
    let peer: PeerInfo?
    let tasks: [WorkTask]
    var front: FrontState?    // 前台（小桌自己這一輪）在做什麼；舊版電腦沒有這個欄位
    var summary: String?      // 電腦算好的一句話（舊版電腦沒有）
}

// ── 前台（電腦上 front.mjs）：小桌自己正在處理的那一輪，跟背景工作分開 ─────────
struct QueuedMessage: Codable, Hashable {
    var from: String?
    var preview: String?
    var at: Double?
}

struct FrontState: Codable, Hashable {
    var busy: Bool
    var trigger: String?       // 這一輪是哪一則訊息觸發的
    var source: String?
    var sourceText: String?    // 手機 App、LINE、語音…
    var steps: Int?            // 已經做了幾步
    var label: String?         // 最近一步在做什麼，例如「操作畫面：點開套件中心」
    var latest: String?
    var startedAt: Double?
    var seconds: Int?
    var queued: Int?           // 幾則訊息排隊等前台處理
    var queue: [QueuedMessage]?
    var recent: [TaskStep]?    // 最近幾步（最新的在最後）
    var statusText: String?

    var stepCount: Int { steps ?? 0 }
    var queuedCount: Int { queued ?? 0 }
    var startDate: Date? { startedAt.flatMap { $0 > 0 ? Date(timeIntervalSince1970: $0 / 1000) : nil } }
    func elapsed(_ now: Date = Date()) -> Int {
        if let d = startDate { return max(0, Int(now.timeIntervalSince(d))) }
        return seconds ?? 0
    }
    // 「已 12 分鐘」：不到一分鐘顯示秒
    func elapsedText(_ now: Date = Date()) -> String {
        let s = elapsed(now)
        return s < 60 ? "\(s) 秒" : "\(s / 60) 分鐘"
    }
    var what: String {
        let t = (trigger ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !t.isEmpty { return t }
        let l = (label ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return l.isEmpty ? "手上的事" : l
    }
    // 狀態列那一句：「小桌正在處理：xxx（第 N 步，已 M 分鐘）」＋「，另有 K 則訊息排隊中」
    func line(_ now: Date = Date()) -> String {
        var s = "小桌正在處理：\(what)（"
        if stepCount > 0 { s += "第 \(stepCount) 步，" }
        s += "已 \(elapsedText(now))）"
        if queuedCount > 0 { s += "，另有 \(queuedCount) 則訊息排隊中" }
        return s
    }
}

// 工作清單裡點進去的那一件：哪一台電腦、哪一件。
struct TaskRef: Hashable {
    let computer: String      // ComputerModel.id
    let key: String
}

enum TaskText {
    static func status(_ s: String) -> String {
        switch s {
        case "running": return "進行中"
        case "done": return "完成"
        case "failed": return "沒有完成"
        case "cancelled": return "已取消"
        case "waiting": return waitingNetText
        case "needs_input": return "等回覆"
        default: return s
        }
    }
    // 每種狀態的圖示形狀都不一樣（色盲也分得出來），一定跟文字一起出現。
    static func symbol(_ s: String) -> String {
        switch s {
        case "running": return "hourglass"
        case "done": return "checkmark.circle.fill"
        case "failed": return "exclamationmark.triangle.fill"
        case "cancelled": return "minus.circle"
        case "waiting": return "wifi.exclamationmark"
        case "needs_input": return "questionmark.bubble"
        default: return "questionmark.circle"
        }
    }
    static func duration(_ sec: Int) -> String {
        if sec < 60 { return "\(sec) 秒" }
        if sec < 3600 { return "\(sec / 60) 分鐘" }
        let m = (sec % 3600) / 60
        return m == 0 ? "\(sec / 3600) 小時" : "\(sec / 3600) 小時 \(m) 分"
    }
}
