#if DEBUG
import Foundation

// 只在 Debug 版（模擬器測試用）才有：用網址叫 App 做事，自動化測試不用人去點畫面。
// Release 版（裝在手機上的）完全沒有這段，別的網頁或 App 不能用連結叫它傳訊息。
//   xiaozhuoapp://debug/send?text=…            傳文字給第一台電腦
//   xiaozhuoapp://debug/sendfile?path=…        把 App 資料夾裡的一個檔案傳過去
//   xiaozhuoapp://debug/open                   打開第一台電腦的聊天
//   xiaozhuoapp://debug/call?file=…            撥通話，把錄好的聲音檔當麥克風送出去
//   xiaozhuoapp://debug/hangup                 掛斷
//   xiaozhuoapp://debug/fetchlast              下載小桌最後傳來的檔案
@MainActor enum Debug {
    // 模擬器畫面測試：每 0.3 秒看一次 Documents/debug-cmd.txt，裡面一行一個 xiaozhuoapp:// 網址，照順序執行後刪掉。
    // （用 simctl openurl 會跳「要在小桌打開嗎？」，用檔案就不用點。）
    static func startPolling(_ model: AppModel) {
        let f = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("debug-cmd.txt")
        Timer.scheduledTimer(withTimeInterval: 0.3, repeats: true) { _ in
            Task { @MainActor in
                guard let t = try? String(contentsOf: f, encoding: .utf8) else { return }
                try? FileManager.default.removeItem(at: f)
                for line in t.split(separator: "\n") {
                    guard let u = URL(string: String(line).trimmingCharacters(in: .whitespaces)) else { continue }
                    if !Extras.shared.handle(url: u) { model.handle(url: u) }
                }
            }
        }
    }
    static func handle(_ url: URL, _ model: AppModel) {
        guard url.scheme == "xiaozhuoapp", url.host == "debug" else { return }
        let q = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let get = { (k: String) in q.first { $0.name == k }?.value ?? "" }
        // xiaozhuoapp://debug/pair?u=http://127.0.0.1:…&c=配對碼：不經過確認畫面直接配對（模擬器測試用）
        if url.path == "/pair" {
            if let l = PairLink(URL(string: "xiaozhuoapp://pair?u=\(Api.enc(get("u")))&c=\(get("c"))&n=test")!) {
                Task { _ = try? await model.pair(l, deviceName: "模擬器") }
            }
            return
        }
        guard let c = model.computers.first else { return }
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        switch url.path {
        case "/send": model.path = [c.id]; c.send(text: get("text"))
        case "/open": model.path = [c.id]
        case "/sendfile":
            let src = docs.appendingPathComponent(get("path"))
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent("Outbox/\(UUID().uuidString)", isDirectory: true)
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let dest = dir.appendingPathComponent(src.lastPathComponent)
            try? FileManager.default.copyItem(at: src, to: dest)
            model.path = [c.id]
            c.send(text: get("text"), files: [LocalFile(url: dest, name: src.lastPathComponent, kind: get("kind").isEmpty ? "file" : get("kind"))])
        case "/call":
            model.path = [c.id]
            c.startCall()
            let f = docs.appendingPathComponent(get("file"))
            Task { try? await Task.sleep(nanoseconds: 2_500_000_000); c.call?.playFile(f) }
        case "/hangup": c.call?.hangup()
        // 當成點了推播：xiaozhuoapp://debug/push?kind=creds&id=…（跟真的點通知走同一段程式）
        case "/push": Extras.shared.open(push: ["kind": get("kind"), "id": get("id"), "computerId": c.info.computerId])
        // 畫面測試用：叫某個畫面做一件事（回覆某則、打開確認框、捲到底…），模擬器上不用人去點
        case "/ui":
            var info: [String: String] = [:]
            for i in q { info[i.name] = i.value ?? "" }
            let action = get("do")
            switch action {
            case "chat": Extras.shared.tab = .chats; model.path = [c.id]
            case "review": Extras.shared.tab = .reviews; Extras.shared.openReview = ReviewRef(computer: c.id, id: get("id"))
            default: break
            }
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: 600_000_000)
                NotificationCenter.default.post(name: .xiaozhuoDebug, object: action, userInfo: info)
            }
        case "/fetchlast":
            if let f = c.messages.last(where: { !$0.mine && $0.files?.isEmpty == false })?.files?.first {
                Task { if let u = try? await c.fetch(f) { try? FileManager.default.copyItem(at: u, to: docs.appendingPathComponent("received-" + f.name)) } }
            }
        default: break
        }
    }
}
#endif

#if DEBUG
extension Notification.Name { static let xiaozhuoDebug = Notification.Name("xiaozhuoDebug") }
#endif

import SwiftUI
// 畫面測試的掛勾：Debug 版收到 xiaozhuoapp://debug/ui?do=… 時呼叫；Release 版什麼都不做。
extension View {
    func debugHook(_ perform: @escaping (String, [String: String]) -> Void) -> some View {
        #if DEBUG
        return onReceive(NotificationCenter.default.publisher(for: .xiaozhuoDebug)) { n in
            perform(n.object as? String ?? "", n.userInfo as? [String: String] ?? [:])
        }
        #else
        return self
        #endif
    }
}
