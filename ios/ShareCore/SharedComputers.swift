import Foundation

// 這支手機配對過的一台電腦。金鑰在 Keychain（keyTag），不在這裡。
struct Computer: Codable, Hashable, Identifiable {
    var id: String            // 這支手機自己給的編號（也是金鑰的 tag）
    var computerId: String    // 電腦那邊的編號
    var name: String
    var baseURL: String
    var deviceId: String
    var lastSeq: Int = 0
    var lastRead: Int = 0
}

// ── 配對過的電腦清單，分享延伸功能也讀得到（App Group） ─────────────────
// 正本還是 App 自己的 computers.json；這裡只是一份給延伸功能看的副本，沒有金鑰、沒有聊天內容。
enum SharedComputers {
    static var root: URL? { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: SharedStore.group) }
    private static var file: URL? { root?.appendingPathComponent("computers.json") }

    static func load() -> [Computer] {
        guard let f = file, let d = try? Data(contentsOf: f) else { return [] }
        return (try? JSONDecoder().decode([Computer].self, from: d)) ?? []
    }

    // 收到每則訊息都會叫到這裡，所以只有名稱、網址、配對真的變了才寫。
    static func save(_ list: [Computer]) {
        let plain = list.map { c in var x = c; x.lastSeq = 0; x.lastRead = 0; return x }
        guard let f = file, plain != load(), let d = try? JSONEncoder().encode(plain) else { return }
        try? d.write(to: f, options: .atomic)
    }

    static func preferred(_ list: [Computer]) -> Computer? {
        list.first { $0.name.localizedCaseInsensitiveContains("Windows") } ?? list.first
    }
}
