import Foundation
#if canImport(ActivityKit)
import ActivityKit
#endif

// App 和小工具（XiaoZhuoWidgets）共用的東西。這個資料夾同時屬於兩個 target。

// ── 小工具看的摘要：App 寫進 App Group，小工具讀 ─────────────────────────
// 每台電腦一份（電腦的 /phone/summary），小工具把幾台加起來顯示。
struct ComputerGlance: Codable, Hashable {
    var computerId: String
    var name: String
    var running: Int
    var runningTitles: [String]
    var pending: Int
    var pendingTitles: [String]
    var hostsTotal: Int
    var hostsBad: Int
    var hostsText: String
    var badNames: [String]
    var owner: String
    var at: Date
}

struct GlanceSnapshot: Codable, Hashable {
    var computers: [ComputerGlance] = []
    var updated: Date = .distantPast

    var running: Int { computers.reduce(0) { $0 + $1.running } }
    var pending: Int { computers.reduce(0) { $0 + $1.pending } }
    var hostsBad: Int { computers.map(\.hostsBad).max() ?? 0 }        // 兩台都會檢查同一批主機，取比較糟的那台
    var hostsTotal: Int { computers.map(\.hostsTotal).max() ?? 0 }
    var badNames: [String] { Array(Set(computers.flatMap(\.badNames))).sorted() }
    var hostsLine: String {
        if hostsTotal == 0 { return "主機：還沒檢查" }
        return hostsBad == 0 ? "主機：\(hostsTotal) 項都正常" : "主機：\(hostsBad) 項異常"
    }
    var owner: String { computers.first { !$0.owner.isEmpty }?.owner ?? "" }
}

enum SharedStore {
    static let group = "group.com.example.xiaozhuo"
    private static let key = "glance.v1"
    static var defaults: UserDefaults? { UserDefaults(suiteName: group) }

    static func load() -> GlanceSnapshot {
        guard let d = defaults?.data(forKey: key), let s = try? JSONDecoder().decode(GlanceSnapshot.self, from: d) else { return GlanceSnapshot() }
        return s
    }
    static func save(_ s: GlanceSnapshot) {
        if let d = try? JSONEncoder().encode(s) { defaults?.set(d, forKey: key) }
    }
}

// ── 即時動態：背景工作的標題和目前步驟 ─────────────────────────────────
// 名稱「XiaoZhuoTaskAttributes」電腦那邊（phone-glance.mjs 的 ATTRIBUTES_TYPE）用來遠端開始，不能改。
// 欄位名稱也要跟電腦送的 JSON 一樣；時間用「1970 年起的秒數」數字，不用 Date（解碼方式不一樣會錯）。
#if canImport(ActivityKit)
struct XiaoZhuoTaskAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        var title: String
        var step: String
        var steps: Int
        var status: String          // running / done / failed / cancelled
        var statusText: String
        var startedAt: Double
        var endedAt: Double

        var startDate: Date { Date(timeIntervalSince1970: startedAt) }
        var running: Bool { status == "running" }
        // 每種狀態的圖示形狀都不一樣（色盲也分得出來），一定跟文字一起出現。
        var symbol: String {
            switch status {
            case "running": return "hourglass"
            case "done": return "checkmark.circle.fill"
            case "failed": return "exclamationmark.triangle.fill"
            case "cancelled": return "minus.circle"
            default: return "questionmark.circle"
            }
        }
    }
    var computer: String
    var computerId: String
    var task: String               // 電腦那邊的工作編號，例如 t12
}
#endif
