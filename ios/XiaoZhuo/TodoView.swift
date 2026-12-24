import SwiftUI

// 「待辦事項」（原本的「待你決定」分頁）：
//   最上面「要你填帳密」：有表單在等時的一行提示，點了跳到對話裡的卡片（CredCard.swift）。
//   接著「需要你決定」：小桌要刪除、推送、對外發送前問你的確認，專案巡檢要你拍板的事（同意／不同意／回一句話，跟以前一樣）。
//   接著是所有還沒完成的待辦：放了多久、目前進度、小桌建議的下一步；可以按「完成」、按「照建議做」、或留言（留言會交給小桌去辦）。
//   已完成的收在最下面，點開才看得到，可以改回未完成。
//   右上角：新增一項、每日待辦追蹤的時間、馬上傳一次追蹤。
// 伺服器：todo-followup.mjs（/phone/todos）、phone-inbox.mjs（/phone/inbox）。舊版的電腦沒有待辦 API 會回 404。
// 狀態一律「圖示形狀 + 文字」，不靠顏色分辨（色盲友善）。

// ── 資料 ─────────────────────────────────────────────────────
struct TodoNote: Codable, Hashable {
    let at: Double
    let by: String                // me：你留的言；xiaozhuo：小桌記的進度
    let text: String
    var date: Date { Date(timeIntervalSince1970: at / 1000) }
}
struct TodoTask: Codable, Hashable {
    let id: Int
    let title: String
    let status: String            // running / done / failed / cancelled / gone（小桌重開過，看不到了）
}
struct TodoItem: Codable, Hashable, Identifiable {
    let id: Int
    let text: String
    let added: Double
    var done: Double?
    var doneWhy: String?
    var source: String?
    let age: String
    var progress: String?
    var suggestion: String?
    var task: TodoTask?
    var notes: [TodoNote]?
    var addedDate: Date { Date(timeIntervalSince1970: added / 1000) }
    var doneDate: Date? { done.map { Date(timeIntervalSince1970: $0 / 1000) } }
    var isDone: Bool { done != nil }
}
struct TodoSettings: Codable, Hashable { var at: String; var enabled: Bool }
struct TodoList: Codable, Hashable {
    let now: Double
    let settings: TodoSettings
    var lastDay: String?
    var last: String?
    let open: [TodoItem]
    let done: [TodoItem]
}

extension Api {
    struct TodoResult: Decodable { let ok: Bool; var forwarded: Bool?; var sent: Bool?; var reason: String?; var to: [String]?; var settings: TodoSettings? }
    private func todoPost(_ path: String, _ obj: [String: Any], timeout: TimeInterval = 30) async throws -> TodoResult {
        try JSONDecoder().decode(TodoResult.self, from: try await request("POST", path, body: try JSONSerialization.data(withJSONObject: obj), timeout: timeout))
    }
    func todos() async throws -> TodoList { try JSONDecoder().decode(TodoList.self, from: try await request("GET", "/phone/todos", timeout: 20)) }
    func todoAdd(_ text: String) async throws -> TodoResult { try await todoPost("/phone/todos", ["text": text]) }
    func todoDone(_ id: Int) async throws -> TodoResult { try await todoPost("/phone/todos/\(id)/done", [:]) }
    func todoReopen(_ id: Int) async throws -> TodoResult { try await todoPost("/phone/todos/\(id)/reopen", [:]) }
    func todoComment(_ id: Int, _ text: String) async throws -> TodoResult { try await todoPost("/phone/todos/\(id)/comment", ["text": text]) }
    func todoSettings(at: String? = nil, enabled: Bool? = nil) async throws -> TodoResult {
        var o: [String: Any] = [:]
        if let at { o["at"] = at }
        if let enabled { o["enabled"] = enabled }
        return try await todoPost("/phone/todos/settings", o)
    }
    func todoFollowupNow() async throws -> TodoResult { try await todoPost("/phone/todos/followup/now", [:], timeout: 90) }
}

// 要回覆的「需要你決定」那一件（哪台電腦的哪一件）。
struct DecisionTarget: Identifiable { let c: ComputerModel; let item: InboxItem; var id: String { item.id } }
// 要留言的那一項待辦。
struct TodoTarget: Identifiable { let c: ComputerModel; let item: TodoItem; var id: String { c.id + "|\(item.id)" } }

// ── 畫面 ─────────────────────────────────────────────────────
struct TodoView: View {
    @Environment(AppModel.self) private var model
    @State private var extras = Extras.shared
    @State private var writing: DecisionTarget?
    @State private var agreeing: DecisionTarget?
    @State private var commenting: TodoTarget?
    @State private var finishing: TodoTarget?
    @State private var adding: ComputerModel?
    @State private var timing: ComputerModel?
    @State private var showDone = false
    @State private var result: String?
    @State private var busy: String?

    var body: some View {
        let computers = model.computers
        ScrollViewReader { proxy in
        List {
            if computers.isEmpty {
                NoteRow(text: "還沒有配對的電腦", symbol: "desktopcomputer")
            } else if extras.pendingCount == 0 && extras.todoCount == 0 && extras.credCount == 0 {
                emptySection
            }
            ForEach(computers) { c in CredRequestsSection(c: c, showName: computers.count > 1) }
            decisionSections(computers)
            todoSections(computers)
            doneSection(computers)
            recentDecisions(computers)
            CredVaultLink(computers: computers)
            Color.clear.frame(height: 1).listRowBackground(Color.clear).id("end")
        }
        .debugHook { a, _ in
            if a == "bottom" { proxy.scrollTo("end", anchor: .bottom) }
            if a == "showdone" { showDone = true }
            if a == "agree", let c = computers.first, let i = extras.inbox[c.id]?.items.first(where: \.open) { agreeing = DecisionTarget(c: c, item: i) }
        }
        }
        .bottomRoom()
        .navigationTitle("待辦事項")
        .toolbar { toolbarContent(computers) }
        .refreshable { for c in computers { await extras.refreshInbox(c); await extras.refreshTodos(c); await extras.refreshCreds(c) } }
        .sheet(item: $writing) { t in WriteReply(target: t) { text in await reply(t, "text", text) } }
        .sheet(item: $commenting) { t in WriteTodoComment(target: t) { text in await comment(t, text) } }
        .sheet(item: $adding) { c in AddTodo(computer: c) { text in await add(c, text) } }
        .sheet(item: $timing) { c in FollowupSettings(computer: c) { msg in result = msg } }
        .alert("確定要同意嗎？", isPresented: Binding(get: { agreeing != nil }, set: { if !$0 { agreeing = nil } }), presenting: agreeing) { t in
            Button("先不要", role: .cancel) {}
            Button("同意，照做") { Task { await reply(t, "yes") } }
        } message: { t in
            Text(t.item.title + (t.item.detail.map { "\n實際要做的是：" + $0 } ?? ""))
        }
        .alert("這項標成完成？", isPresented: Binding(get: { finishing != nil }, set: { if !$0 { finishing = nil } }), presenting: finishing) { t in
            Button("先不要", role: .cancel) {}
            Button("標成完成") { Task { await done(t) } }
        } message: { t in Text(t.item.text) }
        .alert("待辦事項", isPresented: Binding(get: { result != nil }, set: { if !$0 { result = nil } })) {
            Button("好") {}
        } message: { Text(result ?? "") }
    }

    private var emptySection: some View {
        Section {
            Label("現在沒有待辦，也沒有等你決定的事", systemImage: "checkmark.seal")
                .font(.headline).padding(.vertical, 6)
            Text("你交代小桌要做的事會記成待辦、追蹤到做完；每天早上會把還沒完成的整理一則傳給你。小桌要刪除、推送、對外發送之前問你的確認也會出現在這裡。")
                .font(.footnote).foregroundStyle(.secondary)
        }
    }

    // ── 需要你決定 ──
    @ViewBuilder private func decisionSections(_ computers: [ComputerModel]) -> some View {
        ForEach(computers) { c in
            if let l = extras.inbox[c.id] {
                let open = l.items.filter(\.open)
                if !open.isEmpty {
                    Section {
                        ForEach(open) { item in decisionRow(c, item) }
                    } header: {
                        Label(header(c, computers, "需要你決定・\(open.count) 件"), systemImage: "questionmark.bubble")
                    }
                }
            }
            if let e = extras.errors["inbox|" + c.id] { NoteRow(text: "\(c.info.name)：\(e)") }
        }
    }

    private func header(_ c: ComputerModel, _ all: [ComputerModel], _ text: String) -> String {
        all.count > 1 ? "\(c.info.name)・" + text : text
    }

    private func decisionRow(_ c: ComputerModel, _ item: InboxItem) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Label { Text(item.title).font(.headline) } icon: { Image(systemName: "questionmark.bubble") }
            if let bg = item.background, !bg.isEmpty { Text(bg).font(.subheadline).foregroundStyle(.secondary) }
            AdaptiveStack(spacing: 10) {
                if let s = item.source, !s.isEmpty { Label(s, systemImage: "tray") }
                Text("\(Text(item.date, style: .relative))前")
            }
            .font(.caption).foregroundStyle(.secondary)
            if busy == item.id {
                ProgressView("送出中…")
            } else {
                ButtonRow {
                    Button { agreeing = DecisionTarget(c: c, item: item) } label: { Label("同意", systemImage: "hand.thumbsup") }
                    Button { Task { await reply(DecisionTarget(c: c, item: item), "no") } } label: { Label("不同意", systemImage: "hand.thumbsdown") }
                    Button { writing = DecisionTarget(c: c, item: item) } label: { Label("回一句話", systemImage: "text.bubble") }
                }
                .buttonStyle(.bordered)
                .font(.subheadline)
            }
        }
        .padding(.vertical, 4)
    }

    // ── 待辦 ──
    @ViewBuilder private func todoSections(_ computers: [ComputerModel]) -> some View {
        ForEach(computers) { c in
            if let l = extras.todos[c.id], !l.open.isEmpty {
                Section {
                    ForEach(l.open) { item in todoRow(c, item) }
                } header: {
                    Label(header(c, computers, "待辦・\(l.open.count) 項"), systemImage: "list.bullet.clipboard")
                } footer: {
                    Text(l.settings.enabled ? "每天 \(l.settings.at) 會把沒完成的整理一則傳到對話和 LINE。" : "每日待辦追蹤已關閉。")
                }
            }
            if let e = extras.errors["todos|" + c.id] { NoteRow(text: "\(c.info.name)：\(e)") }
            if !extras.supports("todos", c) { NoteRow(text: "\(c.info.name) 的小桌還沒更新，看不到它的待辦", symbol: "arrow.down.circle") }
        }
    }

    private func todoRow(_ c: ComputerModel, _ item: TodoItem) -> some View {
        let key = c.id + "|\(item.id)"
        return VStack(alignment: .leading, spacing: 6) {
            Label { Text(item.text).font(.headline) } icon: { Image(systemName: "circle") }
            AdaptiveStack(spacing: 10) {
                Label(item.age, systemImage: "clock")
                if let s = item.source, !s.isEmpty { Text(sourceText(s)) }
            }
            .font(.caption).foregroundStyle(.secondary)
            if let p = item.progress, !p.isEmpty {
                Label { Text("進度：" + p) } icon: { Image(systemName: taskSymbol(item.task)) }
                    .font(.subheadline).foregroundStyle(.secondary)
            }
            if let s = item.suggestion, !s.isEmpty {
                Label { Text("建議：" + s) } icon: { Image(systemName: "lightbulb") }
                    .font(.subheadline)
            }
            if busy == key {
                ProgressView("送出中…")
            } else {
                ButtonRow {
                    Button { finishing = TodoTarget(c: c, item: item) } label: { Label("完成", systemImage: "checkmark.circle") }
                    if let s = item.suggestion, !s.isEmpty {
                        Button { Task { await comment(TodoTarget(c: c, item: item), "就照你的建議做：" + s) } } label: { Label("照建議做", systemImage: "hand.thumbsup") }
                    }
                    Button { commenting = TodoTarget(c: c, item: item) } label: { Label("留言", systemImage: "text.bubble") }
                }
                .buttonStyle(.bordered)
                .font(.subheadline)
            }
        }
        .padding(.vertical, 4)
    }

    private func sourceText(_ s: String) -> String {
        switch s {
        case "voice": return "語音交代"
        case "phone": return "手機交代"
        case "line": return "LINE 交代"
        default: return s
        }
    }
    private func taskSymbol(_ t: TodoTask?) -> String {
        switch t?.status {
        case "running": return "gearshape.2"
        case "done": return "checkmark.circle"
        case "failed": return "exclamationmark.triangle"
        case "cancelled": return "xmark.circle"
        default: return "info.circle"
        }
    }

    // ── 已完成（收合）──
    @ViewBuilder private func doneSection(_ computers: [ComputerModel]) -> some View {
        let all = computers.flatMap { c in (extras.todos[c.id]?.done ?? []).map { TodoTarget(c: c, item: $0) } }
        if !all.isEmpty {
            Section {
                DisclosureGroup(isExpanded: $showDone) {
                    ForEach(all) { t in doneRow(t) }
                } label: {
                    Label("已完成（\(all.count) 項）", systemImage: "checkmark.circle")
                }
            }
        }
    }

    private func doneRow(_ t: TodoTarget) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Label { Text(t.item.text).lineLimit(3) } icon: { Image(systemName: "checkmark.circle") }
            if let w = t.item.doneWhy, !w.isEmpty { Text(w).font(.caption).foregroundStyle(.secondary).lineLimit(2) }
            if let d = t.item.doneDate { Text("\(Text(d, style: .relative))前完成").font(.caption2).foregroundStyle(.secondary) }
        }
        .opacity(0.75)
        .swipeActions(edge: .trailing) {
            Button { Task { await reopen(t) } } label: { Label("改回未完成", systemImage: "arrow.uturn.backward") }
        }
        .contextMenu {
            Button { Task { await reopen(t) } } label: { Label("改回未完成", systemImage: "arrow.uturn.backward") }
        }
    }

    // ── 最近處理過的決定 ──
    @ViewBuilder private func recentDecisions(_ computers: [ComputerModel]) -> some View {
        let done = recent(computers)
        if !done.isEmpty {
            Section("最近處理過的決定") {
                ForEach(done) { e in decisionDoneRow(e.c, e.item) }
            }
        }
    }
    private func recent(_ computers: [ComputerModel]) -> [DecisionTarget] {
        var all: [DecisionTarget] = []
        for c in computers { for i in extras.inbox[c.id]?.items ?? [] where !i.open { all.append(DecisionTarget(c: c, item: i)) } }
        all.sort { ($0.item.doneAt ?? 0) > ($1.item.doneAt ?? 0) }
        return Array(all.prefix(8))
    }
    private func decisionDoneRow(_ c: ComputerModel, _ item: InboxItem) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Label { Text(item.title).lineLimit(2) } icon: { Image(systemName: item.symbol) }
            Text(item.status == "answered" ? item.answerLabel : "\(item.statusText ?? "")\(item.why.map { "：" + $0 } ?? "")")
                .font(.caption).foregroundStyle(.secondary).lineLimit(2)
            Text(c.info.name).font(.caption2).foregroundStyle(.secondary)
        }
        .opacity(0.75)
    }

    // ── 右上角 ──
    @ToolbarContentBuilder private func toolbarContent(_ computers: [ComputerModel]) -> some ToolbarContent {
        ToolbarItem(placement: .primaryAction) {
            Menu {
                ForEach(computers) { c in
                    Button { adding = c } label: { Label(computers.count > 1 ? "新增待辦（\(c.info.name)）" : "新增待辦", systemImage: "plus") }
                }
                ForEach(computers) { c in
                    Button { timing = c } label: { Label(computers.count > 1 ? "每日追蹤時間（\(c.info.name)）" : "每日追蹤時間", systemImage: "clock") }
                }
                ForEach(computers) { c in
                    Button { Task { await followupNow(c) } } label: { Label(computers.count > 1 ? "現在傳一次追蹤（\(c.info.name)）" : "現在傳一次追蹤", systemImage: "paperplane") }
                }
            } label: { Label("更多", systemImage: "ellipsis.circle") }
            .disabled(computers.isEmpty)
        }
    }

    // ── 動作 ──
    private func reply(_ t: DecisionTarget, _ action: String, _ text: String = "") async {
        busy = t.item.id
        defer { busy = nil }
        do { result = try await extras.reply(t.c, t.item, action: action, text: text) }
        catch { result = "沒送出去：" + Extras.message(error); await extras.refreshInbox(t.c) }
    }
    private func done(_ t: TodoTarget) async {
        busy = t.id
        defer { busy = nil }
        do { _ = try await t.c.api.todoDone(t.item.id) } catch { result = "沒標成功：" + Extras.message(error) }
        await extras.refreshTodos(t.c)
    }
    private func reopen(_ t: TodoTarget) async {
        do { _ = try await t.c.api.todoReopen(t.item.id) } catch { result = "沒改成功：" + Extras.message(error) }
        await extras.refreshTodos(t.c)
    }
    private func comment(_ t: TodoTarget, _ text: String) async {
        busy = t.id
        defer { busy = nil }
        do {
            let r = try await t.c.api.todoComment(t.item.id, text)
            result = r.forwarded == true ? "已經交給小桌，它會在對話裡回你。" : "留言記下來了。"
        } catch { result = "沒送出去：" + Extras.message(error) }
        await extras.refreshTodos(t.c)
    }
    private func add(_ c: ComputerModel, _ text: String) async {
        do { _ = try await c.api.todoAdd(text) } catch { result = "沒加成功：" + Extras.message(error) }
        await extras.refreshTodos(c)
    }
    private func followupNow(_ c: ComputerModel) async {
        do {
            let r = try await c.api.todoFollowupNow()
            result = r.sent == true ? "已經傳到 " + (r.to ?? []).joined(separator: "、") + "。" : (r.reason?.isEmpty == false ? r.reason! : "沒有傳出去")
        } catch { result = "沒傳出去：" + Extras.message(error) }
    }
}

// 待辦留言：寫完按送出，會交給小桌去辦（派工、改內容、標完成）。
struct WriteTodoComment: View {
    let target: TodoTarget
    let send: (String) async -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var sending = false
    @FocusState private var focus: Bool

    var body: some View {
        NavigationStack {
            Form {
                Section("這一項待辦") {
                    Text(target.item.text)
                    if let s = target.item.suggestion, !s.isEmpty { Text("小桌的建議：" + s).font(.footnote).foregroundStyle(.secondary) }
                }
                if let notes = target.item.notes, !notes.isEmpty {
                    Section("之前的紀錄") {
                        ForEach(Array(notes.suffix(8).enumerated()), id: \.offset) { _, n in
                            VStack(alignment: .leading, spacing: 2) {
                                Text((n.by == "me" ? "你：" : "小桌：") + n.text).font(.footnote)
                                Text("\(Text(n.date, style: .relative))前").font(.caption2).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                Section {
                    TextField("例如：先派背景工作做、改成下週再做、這項做完了", text: $text, axis: .vertical)
                        .lineLimit(3...8).focused($focus)
                } footer: {
                    Text("留言會記在這一項底下，同時交給小桌照你說的辦，結果在對話裡回你。")
                }
            }
            .navigationTitle("留言")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(sending ? "送出中…" : "送出") {
                        sending = true
                        Task { await send(text.trimmingCharacters(in: .whitespacesAndNewlines)); dismiss() }
                    }
                    .disabled(sending || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .onAppear { focus = true }
        }
    }
}

// 新增一項待辦。
struct AddTodo: View {
    let computer: ComputerModel
    let send: (String) async -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var sending = false
    @FocusState private var focus: Bool

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("要做什麼", text: $text, axis: .vertical)
                        .lineLimit(2...6).focused($focus)
                } footer: {
                    Text("加到 \(computer.info.name) 的待辦，小桌會追蹤到做完。")
                }
            }
            .navigationTitle("新增待辦")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(sending ? "加入中…" : "加入") {
                        sending = true
                        Task { await send(text.trimmingCharacters(in: .whitespacesAndNewlines)); dismiss() }
                    }
                    .disabled(sending || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .onAppear { focus = true }
        }
    }
}

// 每日待辦追蹤的時間和開關。
struct FollowupSettings: View {
    let computer: ComputerModel
    let done: (String) -> Void
    @State private var extras = Extras.shared
    @Environment(\.dismiss) private var dismiss
    @State private var time = Date()
    @State private var enabled = true
    @State private var saving = false
    @State private var error: String?

    private static let fmt: DateFormatter = { let f = DateFormatter(); f.locale = Locale(identifier: "en_US_POSIX"); f.dateFormat = "HH:mm"; return f }()

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Toggle("每天傳待辦追蹤", isOn: $enabled)
                    DatePicker("時間", selection: $time, displayedComponents: .hourAndMinute)
                        .disabled(!enabled)
                } footer: {
                    Text("每天這個時間把還沒完成的待辦整理一則，傳到對話（會推播）和 LINE。沒有待辦就不傳；電腦那時沒開，開機後當天補傳一次。")
                }
                if let error { Section { NoteRow(text: error) } }
            }
            .navigationTitle("每日待辦追蹤")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "儲存中…" : "儲存") { Task { await save() } }.disabled(saving)
                }
            }
            .onAppear {
                if let s = extras.todos[computer.id]?.settings {
                    enabled = s.enabled
                    if let d = FollowupSettings.fmt.date(from: s.at) {
                        let parts = Calendar.current.dateComponents([.hour, .minute], from: d)
                        time = Calendar.current.date(bySettingHour: parts.hour ?? 8, minute: parts.minute ?? 30, second: 0, of: Date()) ?? Date()
                    }
                }
            }
        }
    }

    private func save() async {
        saving = true
        defer { saving = false }
        let at = FollowupSettings.fmt.string(from: time)
        do {
            let r = try await computer.api.todoSettings(at: at, enabled: enabled)
            await extras.refreshTodos(computer)
            let s = r.settings ?? TodoSettings(at: at, enabled: enabled)
            done(s.enabled ? "之後每天 \(s.at) 傳待辦追蹤。" : "每日待辦追蹤已關閉。")
            dismiss()
        } catch { self.error = "沒存成功：" + Extras.message(error) }
    }
}
