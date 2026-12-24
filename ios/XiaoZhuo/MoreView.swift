import SwiftUI

// 「更多」分頁：晨間簡報、遠端看螢幕、語音捷徑的用法。
struct MoreView: View {
    @Environment(AppModel.self) private var model
    @State private var extras = Extras.shared
    @State private var debugRemote = false

    var body: some View {
        @Bindable var extras = extras
        List {
            Section {
                NavigationLink { BriefingView() } label: {
                    Label { VStack(alignment: .leading) { Text("晨間簡報"); Text("背景工作、今天的提醒").font(.caption).foregroundStyle(.secondary) } }
                        icon: { Image(systemName: "sun.horizon") }
                }
                NavigationLink { RemoteScreenView() } label: {
                    Label { VStack(alignment: .leading) { Text("遠端看螢幕"); Text("看電腦畫面、點一下、打字").font(.caption).foregroundStyle(.secondary) } }
                        icon: { Image(systemName: "display") }
                }
            }
            Section("不用打開 App 就能叫小桌") {
                Label("對 Siri 說「問小桌」，接著說你要問的事；小桌回答了 Siri 會直接唸。", systemImage: "mic")
                Label("對 Siri 說「跟小桌通話」，會打開 App 直接開始通話。", systemImage: "phone")
                Label("動作按鈕：設定 → 動作按鈕 → 捷徑 → 選「問小桌」或「跟小桌通話」。", systemImage: "button.horizontal.top.press")
                Label("捷徑 App 裡也找得到這兩個動作，可以選要送到哪一台電腦，沒選就送到 Windows。", systemImage: "square.stack.3d.up")
            }
            .font(.subheadline)
        }
        .bottomRoom()
        .navigationTitle("更多")
        // 從推播點進來：直接打開那一張簡報。
        .navigationDestination(item: $extras.openBriefing) { ref in BriefingView(computerId: ref.computer, day: ref.day) }
        .navigationDestination(isPresented: $debugRemote) { RemoteScreenView() }
        .debugHook { a, _ in if a == "remote" { extras.tab = .more; debugRemote = true } }
    }
}
