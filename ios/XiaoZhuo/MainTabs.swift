import SwiftUI

// 最外層：五個分頁（對話、待驗收、待辦事項、主機狀態、更多）。「待辦事項」原本叫「待你決定」，現在最上面是需要你決定的事，下面是待辦。原本的首頁（電腦清單、聊天）放在第一個分頁，其他是新加的功能。
// 分頁的圖示形狀都不一樣，一定配文字；數字標記只用來提示，不靠顏色分辨狀態。
struct MainTabs: View {
    @Environment(AppModel.self) private var model
    @State private var extras = Extras.shared
    @Environment(\.scenePhase) private var phase

    var body: some View {
        @Bindable var extras = extras
        TabView(selection: $extras.tab) {
            RootView()
                .tabItem { Label("對話", systemImage: "bubble.left.and.bubble.right") }
                .badge(extras.credCount)            // 等你填的帳密表單在對話裡
                .tag(AppTab.chats)
            NavigationStack { ReviewView() }
                .tabItem { Label("待驗收", systemImage: "checklist") }
                .badge(extras.reviewCount)
                .tag(AppTab.reviews)
            NavigationStack { TodoView() }
                .tabItem { Label("待辦事項", systemImage: "list.bullet.clipboard") }
                .badge(extras.pendingCount + extras.todoCount)
                .tag(AppTab.inbox)
            NavigationStack { HostsView() }
                .tabItem { Label("主機狀態", systemImage: "server.rack") }
                .badge(extras.hostsBad > 0 ? Text("異常") : nil)
                .tag(AppTab.hosts)
            NavigationStack { MoreView() }
                .tabItem { Label("更多", systemImage: "ellipsis.circle") }
                .tag(AppTab.more)
        }
        // App 在前景時：一開始和每 30 秒更新一次待決定、待辦、主機、小工具；順便看要不要開即時動態。
        .task(id: phase) {
            guard phase == .active else { return }
            LiveActivities.shared.start()
            while !Task.isCancelled {
                ShareQueue.shared.drain()
                await extras.refreshAll()
                LiveActivities.shared.scan()
                try? await Task.sleep(nanoseconds: 30_000_000_000)
            }
        }
    }
}

// 選要看哪一台電腦（不只一台時才顯示）。
struct ComputerPicker: View {
    let computers: [ComputerModel]
    @Binding var selection: String?
    var body: some View {
        if computers.count > 1 {
            Picker("電腦", selection: $selection) {
                ForEach(computers) { c in Text(c.info.name).tag(Optional(c.id)) }
            }
            .pickerStyle(.segmented)
        }
    }
}

// 錯誤或「還不支援」的一行說明。
struct NoteRow: View {
    let text: String
    var symbol = "exclamationmark.triangle"
    var body: some View {
        Label(text, systemImage: symbol).font(.footnote).foregroundStyle(.secondary)
    }
}
