import SwiftUI

// 背景工作：電腦上的小桌交給背景工作者在做的事（以及派給另一台電腦的）。
// 狀態一律「圖示形狀＋文字」，不靠顏色分辨。

// 狀態標籤：沙漏＝進行中、打勾＝完成、三角驚嘆號＝沒有完成、減號圓圈＝已取消。
struct TaskStatusLabel: View {
    let status: String
    var body: some View {
        Label(TaskText.status(status), systemImage: TaskText.symbol(status))
    }
}

// 聊天畫面上方的狀態列。
// 前台（小桌自己這一輪）在忙：「小桌正在處理：xxx（第 N 步，已 M 分鐘）」，有排隊訊息再加「另有 K 則訊息排隊中」。
// 前台閒著：背景工作幾個進行中；都沒有在做才是「沒有進行中的工作」。每種狀態圖示形狀都不同，一定跟文字一起出現。
struct TasksBadge: View {
    let c: ComputerModel
    @State private var show = false

    // 步驟說明只取第一行、去掉多餘空白，最多 60 個字（畫面上再依寬度截斷）
    static func short(_ s: String) -> String {
        let one = s.split(whereSeparator: \.isNewline).first.map(String.init) ?? s
        let t = one.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return t.count > 60 ? String(t.prefix(60)) + "…" : t
    }

    enum Kind { case front, queued, background, idle }
    static func kind(_ b: TaskBoard) -> Kind {
        if b.front?.busy == true { return .front }
        if (b.front?.queuedCount ?? 0) > 0 { return .queued }
        return b.running > 0 ? .background : .idle
    }
    static func symbol(_ k: Kind) -> String {
        switch k {
        case .front: return "person.crop.circle.badge.clock"
        case .queued: return "tray.full"
        case .background: return "gearshape.2.fill"
        case .idle: return "pause.circle"
        }
    }
    static func text(_ b: TaskBoard, _ now: Date) -> String {
        switch kind(b) {
        case .front:
            let f = b.front!
            return f.line(now) + (b.running > 0 ? "；背景 \(b.running) 個進行中" : "")
        case .queued:
            let n = b.front?.queuedCount ?? 0
            return "有 \(n) 則訊息準備處理" + (b.running > 0 ? "；背景 \(b.running) 個進行中" : "")
        case .background: return "\(b.running) 個工作進行中"
        case .idle: return "沒有進行中的工作"
        }
    }
    // 第二段（淡色）：前台在忙時是最近一步；背景在做時是那件的最近一步
    static func detail(_ b: TaskBoard) -> String? {
        switch kind(b) {
        case .front:
            let l = b.front?.label ?? b.front?.recent?.last?.label ?? ""
            return l.isEmpty ? nil : short(l)
        case .background, .queued:
            if let t = b.tasks.first(where: \.running), let s = t.steps.last { return short(s.label) }
            return nil
        case .idle: return nil
        }
    }

    var body: some View {
        if c.tasksSupported, let b = c.board, !b.tasks.isEmpty || b.front?.busy == true || (b.front?.queuedCount ?? 0) > 0 {
            let k = TasksBadge.kind(b)
            let active = k != .idle
            Button { show = true } label: {
                TimelineView(.periodic(from: .now, by: 15)) { ctx in
                    let main = TasksBadge.text(b, ctx.date)
                    HStack(spacing: 6) {
                        Image(systemName: TasksBadge.symbol(k))
                        if k == .front {
                            // 前台那句比較長：可以折成兩行，不截掉「另有 K 則訊息排隊中」
                            VStack(alignment: .leading, spacing: 1) {
                                Text(main).lineLimit(2).fixedSize(horizontal: false, vertical: true)
                                if let d = TasksBadge.detail(b) {
                                    Text("目前：" + d).lineLimit(1).truncationMode(.tail).foregroundStyle(.secondary).font(.caption)
                                }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                        } else {
                            Text(main).lineLimit(1).fixedSize()          // 這段一定完整顯示
                            // 目前步驟：太長就在尾巴截斷成「…」，只佔剩下的空間，不會把別的東西擠掉
                            if let d = TasksBadge.detail(b) {
                                Text("・" + d).lineLimit(1).truncationMode(.tail).foregroundStyle(.secondary)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            } else {
                                Spacer(minLength: 4)
                            }
                        }
                        Image(systemName: "chevron.right").font(.caption2)
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(main + "，點一下看詳細")
                }
                .font(.footnote.weight(active ? .semibold : .regular))
                // 沒有在做時只把字和圖示調淡（用系統的次要文字色，對比仍夠），背景維持實心
                .foregroundStyle(active ? Color.primary : Color.secondary)
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)     // 大字體也最多兩行
                .padding(.horizontal, 12).padding(.vertical, 7)
                .frame(maxWidth: .infinity)
                // 實心不透明背景（跟聊天頁同色，深淺色模式自動切換），底下的訊息不會透上來
                .background(Color(.systemBackground))
                // 底部一條細分隔線，跟下面的聊天內容分開
                .overlay(alignment: .bottom) { Divider() }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .sheet(isPresented: $show) { TasksSheet(computers: [c]) }
            .debugHook { a, _ in if a == "tasks" { show = true } }
        }
    }
}

// 首頁的一列：小桌自己在忙的電腦、所有電腦加起來幾個背景工作在做。
struct TasksSummaryRow: View {
    let computers: [ComputerModel]
    var body: some View {
        let total = computers.reduce(0) { $0 + $1.runningTasks }
        let busy = computers.filter { $0.board?.front?.busy == true }
        let active = total > 0 || !busy.isEmpty
        HStack(spacing: 12) {
            Image(systemName: !busy.isEmpty ? "person.crop.circle.badge.clock" : total > 0 ? "gearshape.2.fill" : "gearshape.2").font(.title2).frame(width: 36)
            VStack(alignment: .leading, spacing: 4) {
                Text(!busy.isEmpty ? "小桌正在處理" + (total > 0 ? "・背景 \(total) 個" : "") : total > 0 ? "\(total) 個背景工作進行中" : "背景工作").font(.headline)
                Text(computers.map { c -> String in
                    let bg = c.runningTasks > 0 ? "背景 \(c.runningTasks) 個在做" : "背景沒有在做"
                    if let f = c.board?.front, f.busy { return "\(c.info.name)：正在處理「\(f.what)」，\(bg)" }
                    return "\(c.info.name)：\(c.runningTasks > 0 ? "\(c.runningTasks) 個在做" : "沒有在做")"
                }.joined(separator: "　"))
                    .font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
            }
        }
        .opacity(active ? 1 : 0.6)
        .padding(.vertical, 4)
    }
}

// 工作清單。可以放一台或多台電腦，每台一段。
struct TasksSheet: View {
    let computers: [ComputerModel]
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                ForEach(computers) { c in
                    Section {
                        ComputerTasks(c: c)
                    } header: {
                        AdaptiveStack {
                            Label(c.info.name, systemImage: "desktopcomputer")
                            FlexSpace(minLength: 0)
                            ConnLabel(conn: c.conn).font(.caption)
                        }
                    }
                }
            }
            .navigationTitle("工作狀態")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
            .navigationDestination(for: TaskRef.self) { ref in
                if let c = computers.first(where: { $0.id == ref.computer }) { TaskDetailView(c: c, key: ref.key) }
            }
            .refreshable { for c in computers { await c.refreshTasks() } }
            // 電腦會即時推更新；這裡再每 15 秒補抓一次，連線斷掉時也不會停在舊的。
            .task {
                while !Task.isCancelled {
                    for c in computers { await c.refreshTasks() }
                    try? await Task.sleep(nanoseconds: 15_000_000_000)
                }
            }
        }
    }
}

private struct ComputerTasks: View {
    let c: ComputerModel
    var body: some View {
        if !c.tasksSupported {
            Label("這台電腦的小桌版本還不能看背景工作，更新之後就會出現。", systemImage: "info.circle").foregroundStyle(.secondary)
        } else if let b = c.board {
            if let e = c.tasksError { Label(e, systemImage: "exclamationmark.triangle").font(.footnote) }
            if let f = b.front { FrontRows(f: f) }
            if b.tasks.isEmpty {
                Label(b.front?.busy == true ? "背景沒有工作" : "目前沒有背景工作", systemImage: "tray").foregroundStyle(.secondary)
            } else {
                let running = b.tasks.filter(\.running), rest = b.tasks.filter { !$0.running }
                if running.isEmpty { Label(b.front?.busy == true ? "背景沒有進行中的工作" : "沒有進行中的工作", systemImage: "pause.circle").foregroundStyle(.secondary) }
                ForEach(running) { t in NavigationLink(value: TaskRef(computer: c.id, key: t.key)) { TaskRow(t: t) } }
                if !rest.isEmpty {
                    Text("之前做過的").font(.caption).foregroundStyle(.secondary).padding(.top, 4)
                    ForEach(rest) { t in NavigationLink(value: TaskRef(computer: c.id, key: t.key)) { TaskRow(t: t) } }
                }
            }
            if let p = b.peer {
                Label("另一台（\(p.name)）\(p.online ? "在線上" : "目前連不上")", systemImage: p.online ? "link" : "link.badge.plus")
                    .font(.caption).foregroundStyle(.secondary)
            }
        } else if let e = c.tasksError {
            Label(e, systemImage: "exclamationmark.triangle").font(.footnote)
        } else {
            HStack { ProgressView(); Text("讀取中…").foregroundStyle(.secondary) }
        }
    }
}

// 前台：小桌自己正在處理的那一輪（最近幾步），以及排隊等它處理的訊息。
private struct FrontRows: View {
    let f: FrontState
    var body: some View {
        if f.busy {
            VStack(alignment: .leading, spacing: 5) {
                Label("小桌正在處理", systemImage: "person.crop.circle.badge.clock").font(.subheadline.weight(.semibold))
                Text(f.what).font(.headline).lineLimit(3)
                TimelineView(.periodic(from: .now, by: 5)) { ctx in
                    Text(([f.sourceText.map { "來自\($0)" }, f.stepCount > 0 ? "第 \(f.stepCount) 步" : nil, "已 \(f.elapsedText(ctx.date))"] as [String?]).compactMap { $0 }.joined(separator: "・"))
                        .font(.subheadline).foregroundStyle(.secondary)
                }
                let recent = f.recent ?? []
                if recent.isEmpty {
                    Text("剛開始，還在想要怎麼做").font(.caption).foregroundStyle(.secondary)
                } else {
                    Text("最近幾步（最新的在最下面）").font(.caption).foregroundStyle(.secondary).padding(.top, 2)
                    ForEach(Array(recent.enumerated()), id: \.offset) { i, s in
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Image(systemName: i == recent.count - 1 ? "arrow.right.circle" : "checkmark").frame(width: 16)
                            Text(s.label).lineLimit(2)
                            Spacer(minLength: 4)
                            Text(s.date, style: .time).font(.caption2)
                        }
                        .font(.caption).foregroundStyle(i == recent.count - 1 ? Color.primary : Color.secondary)
                    }
                }
            }
            .padding(.vertical, 3)
        }
        if f.queuedCount > 0 {
            VStack(alignment: .leading, spacing: 4) {
                Label(f.busy ? "另有 \(f.queuedCount) 則訊息排隊中，這一輪做完就處理" : "\(f.queuedCount) 則訊息準備處理", systemImage: "tray.full")
                    .font(.subheadline.weight(.semibold))
                ForEach(Array((f.queue ?? []).enumerated()), id: \.offset) { _, m in
                    Label((m.from.map { "\($0)：" } ?? "") + (m.preview ?? ""), systemImage: "envelope")
                        .font(.caption).foregroundStyle(.secondary).lineLimit(2)
                }
            }
            .padding(.vertical, 3)
        }
    }
}

// 誰在做：這台自己做、派給另一台、或是另一台派來的。
private func placeText(_ t: WorkTask) -> String? {
    if t.place == "peer" { return "派給 \(t.peer ?? "另一台電腦") 做" }
    if let f = t.from, !f.isEmpty { return "\(f) 派來的" }
    return nil
}

private func timeText(_ t: WorkTask, _ now: Date) -> String {
    t.running ? "已經做了 \(TaskText.duration(t.elapsed(now)))" : "花了 \(TaskText.duration(t.elapsed(now)))"
}

struct TaskRow: View {
    let t: WorkTask
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(t.title).font(.headline).lineLimit(2)
            TimelineView(.periodic(from: .now, by: 5)) { ctx in
                AdaptiveStack {
                    TaskStatusLabel(status: t.shownStatus).font(.subheadline.weight(.semibold))
                    Text("・" + timeText(t, ctx.date)).font(.subheadline).foregroundStyle(.secondary)
                }
            }
            if let p = placeText(t) { Label(p, systemImage: t.place == "peer" ? "arrow.up.forward.app" : "arrow.down.backward.circle").font(.caption).foregroundStyle(.secondary) }
            if t.running {
                if t.steps.isEmpty {
                    Text("剛開始，還在想要怎麼做").font(.caption).foregroundStyle(.secondary)
                } else {
                    ForEach(Array(t.steps.suffix(3).enumerated()), id: \.offset) { i, s in
                        Label(s.label, systemImage: i == min(2, t.steps.count - 1) ? "arrow.right.circle" : "checkmark")
                            .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
            }
        }
        .padding(.vertical, 3)
    }
}

// 單一件：交代的內容、全部步驟、結果。
struct TaskDetailView: View {
    let c: ComputerModel
    let key: String
    @State private var t: WorkTask?
    @State private var error: String?
    @State private var showAsk = false

    var body: some View {
        List {
            if let t {
                Section {
                    Text(t.title).font(.title3.bold())
                    TimelineView(.periodic(from: .now, by: 5)) { ctx in
                        AdaptiveStack {
                            TaskStatusLabel(status: t.shownStatus).font(.body.weight(.semibold))
                            Text("・" + timeText(t, ctx.date)).foregroundStyle(.secondary)
                        }
                    }
                    LabeledContent("開始時間", value: t.startDate.formatted(date: .abbreviated, time: .shortened))
                    if let p = placeText(t) { LabeledContent("誰在做", value: p) }
                    if let n = t.changes, n > 0 { LabeledContent("中途改過指示", value: "\(n) 次") }
                }
                if let i = t.instructions, !i.isEmpty {
                    Section("交代的內容") {
                        DisclosureGroup(isExpanded: $showAsk) {
                            Text(i).font(.callout).textSelection(.enabled)
                        } label: {
                            Text(i).font(.callout).lineLimit(showAsk ? 1 : 3).foregroundStyle(.secondary)
                        }
                    }
                }
                if t.running, let l = t.latest, !l.isEmpty {
                    Section("它最近寫的說明") { Text("…" + l).font(.callout).textSelection(.enabled) }
                }
                Section(t.steps.isEmpty ? "步驟" : "步驟（\(t.steps.count) 步，最新的在最下面）") {
                    if t.steps.isEmpty {
                        Text(t.place == "peer" ? "派給另一台的工作看不到步驟，只看得到結果。" : (t.running ? "剛開始，還沒有動手。" : "沒有記到步驟。"))
                            .foregroundStyle(.secondary)
                    }
                    ForEach(Array(t.steps.enumerated()), id: \.offset) { i, s in
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            Text("\(i + 1).").font(.caption.monospacedDigit()).foregroundStyle(.secondary).frame(width: 28, alignment: .trailing)
                            Text(s.label).font(.callout)
                            Spacer(minLength: 4)
                            Text(s.date, style: .time).font(.caption2).foregroundStyle(.secondary)
                        }
                    }
                }
                if let e = t.error, !e.isEmpty {
                    Section("沒有完成的原因") { Label(e, systemImage: "exclamationmark.triangle").textSelection(.enabled) }
                }
                Section("結果") {
                    if let r = t.result, !r.isEmpty {
                        Text(r).font(.callout).textSelection(.enabled)
                    } else {
                        Text(t.running ? "還在做，做完結果會出現在這裡。" : "沒有結果。").foregroundStyle(.secondary)
                    }
                }
            } else if let error {
                Label(error, systemImage: "exclamationmark.triangle")
            } else {
                HStack { ProgressView(); Text("讀取中…").foregroundStyle(.secondary) }
            }
        }
        .navigationTitle("工作內容")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        // 還在做的每 5 秒更新一次；做完就不用再抓了。
        .task {
            while !Task.isCancelled {
                await load()
                if let t, !t.running { break }
                try? await Task.sleep(nanoseconds: 5_000_000_000)
            }
        }
    }

    private func load() async {
        do {
            t = try await c.api.task(key)
            error = nil
        } catch {
            let status = (error as? ApiError)?.status ?? 0
            self.error = status == 404 ? "找不到這件工作，可能已經太舊被清掉了。" : "讀不到：" + ((error as? ApiError)?.message ?? error.localizedDescription)
        }
    }
}
