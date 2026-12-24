import SwiftUI

// 連線狀態：一律用圖示形狀＋文字，不只靠顏色。
struct ConnLabel: View {
    let conn: Conn
    var body: some View {
        switch conn {
        case .online: Label("已連線", systemImage: "checkmark.circle.fill")
        case .connecting: Label("連線中…", systemImage: "arrow.triangle.2.circlepath")
        case .offline: Label(waitingNetText, systemImage: "wifi.exclamationmark")
        }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model
    @State private var showPair = false
    @State private var showTasks = false

    var body: some View {
        @Bindable var model = model
        NavigationStack(path: $model.path) {
            Group {
                if model.computers.isEmpty && ShareQueue.shared.jobs.isEmpty { empty } else { list }
            }
            .navigationTitle("小桌")
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button { showPair = true } label: { Label("配對電腦", systemImage: "plus") }
                }
            }
            .navigationDestination(for: String.self) { id in
                if let c = model.find(id) { ChatView(c: c) } else { Text("這台電腦已經取消配對了") }
            }
        }
        .sheet(isPresented: $showPair) { PairView(link: nil) }
        .sheet(item: $model.pairRequest) { link in PairView(link: link) }
    }

    private var empty: some View {
        VStack(spacing: 18) {
            Image(systemName: "desktopcomputer").font(.system(size: 54)).foregroundStyle(.secondary)
            Text("還沒有配對的電腦").font(.title3.bold())
            Text("在電腦上跟小桌說「配對手機」，或從系統匣選「iPhone（小桌 App）→ 配對新的 iPhone」，再用這裡掃畫面上的 QR code。")
                .multilineTextAlignment(.center).foregroundStyle(.secondary).padding(.horizontal, 32)
            Button { showPair = true } label: { Label("配對電腦", systemImage: "qrcode.viewfinder").padding(.horizontal, 8) }
                .buttonStyle(.borderedProminent).controlSize(.large)
        }
    }

    private var list: some View {
        // 有背景工作功能、而且有過工作（或小桌自己正在忙）的電腦，才在最上面放「工作狀態」那一列。
        let withTasks = model.computers.filter { $0.tasksSupported && (!($0.board?.tasks.isEmpty ?? true) || $0.board?.front?.busy == true || ($0.board?.front?.queuedCount ?? 0) > 0) }
        return List {
            if !withTasks.isEmpty {
                Section {
                    Button { showTasks = true } label: { TasksSummaryRow(computers: withTasks) }
                        .buttonStyle(.plain)
                }
            }
            if !ShareQueue.shared.jobs.isEmpty {
                Section("還沒送出的分享") {
                    ForEach(ShareQueue.shared.jobs) { j in ShareJobCard(job: j) }
                }
            }
            Section {
                ForEach(model.computers) { c in
                    NavigationLink(value: c.id) { ComputerRow(c: c) }
                }
            }
        }
        .bottomRoom()
        .refreshable { for c in model.computers { await c.sync(); await c.refreshTasks() } }
        .sheet(isPresented: $showTasks) { TasksSheet(computers: model.computers.filter(\.tasksSupported)) }
    }
}

struct ComputerRow: View {
    let c: ComputerModel
    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "desktopcomputer").font(.title2).dynamicTypeSize(...DynamicTypeSize.xxxLarge).frame(width: 36)
            VStack(alignment: .leading, spacing: 4) {
                AdaptiveStack(vAlign: .firstTextBaseline) {
                    Text(c.info.name).font(.headline)
                    FlexSpace(minLength: 4)
                    if let m = c.messages.last { Text(m.date, style: .time).font(.caption).foregroundStyle(.secondary) }
                }
                Text(c.typing ? "小桌正在處理…" : (c.messages.last?.preview ?? "還沒有訊息")).lineLimit(2).font(.subheadline).foregroundStyle(.secondary)
                AdaptiveStack {
                    ConnLabel(conn: c.conn).font(.caption).foregroundStyle(.secondary)
                    if c.runningTasks > 0 {
                        Label("\(c.runningTasks) 個工作進行中", systemImage: "gearshape.2.fill").font(.caption).foregroundStyle(.secondary)
                    }
                    if let n = Extras.shared.creds[c.id]?.requests.count, n > 0 {
                        Label("要你填帳密", systemImage: "key.fill").font(.caption.bold())
                    }
                    FlexSpace(minLength: 0)
                    if c.unread > 0 {
                        Text("\(c.unread) 則未讀").font(.caption.bold()).padding(.horizontal, 8).padding(.vertical, 2)
                            .background(Capsule().strokeBorder(.primary, lineWidth: 1))
                    }
                }
            }
        }
        .padding(.vertical, 4)
    }
}
