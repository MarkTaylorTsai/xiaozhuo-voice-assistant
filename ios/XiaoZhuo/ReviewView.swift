import QuickLook
import SwiftUI

// 「待驗收」：做好、等你看的成果（背景工作都算）。
// 每一件有白話摘要、產出的檔案（點一下預覽）、網址、commit、分支；可以一鍵「通過」，或留言說要怎麼改，
// 留言後電腦會自動開一件背景工作去改，改好同一件多一個版本、回到待驗收。
// 狀態一律「圖示形狀 + 文字」，不靠顏色分辨（色盲友善）。
// 伺服器：phone-review.mjs（/phone/reviews）。舊版的電腦沒有這個功能會回 404。
// 主題資料夾：每件有 group（主題），清單先列資料夾（主題名、裡面幾件待驗收），點進去才看到那個主題的每一件；
// 只有一件的主題直接顯示那一件。資料夾裡可以多選一次通過，也可以整個資料夾一次通過（都會先問一次、顯示幾件）。
// 每一件還是各自一個驗收項目；留言要修改仍然一件一件做；「要你決定」的事不會被一次通過。
// 舊版的電腦沒有 group：照舊平鋪清單。

// ── 資料 ─────────────────────────────────────────────────────
struct ReviewRow: Codable, Hashable, Identifiable {
    let id: String
    let kind: String?             // review / decision（舊版沒有）
    let group: String?            // 主題（資料夾）；舊版的電腦沒有
    let title: String
    let source: String
    let status: String            // pending / approved / changes
    let statusText: String
    let fixing: Bool
    let created: Double
    let updated: Double
    let finished: Double
    let version: Int
    let summary: String
    let files: Int
    let links: Int
    let commits: Int
    let comments: Int
    var finishedDate: Date { Date(timeIntervalSince1970: finished / 1000) }
    var isDecision: Bool { kind == "decision" }
    var isWaiting: Bool { status == "pending" && !fixing }
    var isWorking: Bool { status == "changes" || fixing }
    var isActive: Bool { isWaiting || isWorking }
    var canBatchApprove: Bool { isWaiting && !isDecision }        // 一次通過只過成果；要你決定的事單獨處理
}
struct ReviewList: Codable, Hashable {
    let now: Double
    let pending: Int
    let changes: Int
    let items: [ReviewRow]
}
struct ReviewBatchResult: Decodable {
    struct Skip: Decodable { let id: String; let title: String; let why: String }
    let ok: Bool
    var approved: [String]
    var skipped: [Skip]
}
struct ReviewFile: Codable, Hashable, Identifiable {
    let fid: String
    let name: String
    let size: Int
    let mime: String
    let ok: Bool
    var id: String { fid }
    var sizeText: String { ByteCountFormatter.string(fromByteCount: Int64(size), countStyle: .file) }
    var symbol: String {
        let n = name.lowercased()
        if mime.hasPrefix("image/") { return "photo" }
        if n.hasSuffix(".pdf") { return "doc.richtext" }
        if n.hasSuffix(".docx") || n.hasSuffix(".doc") || n.hasSuffix(".md") || n.hasSuffix(".txt") { return "doc.text" }
        if n.hasSuffix(".xlsx") || n.hasSuffix(".csv") { return "tablecells" }
        if n.hasSuffix(".pptx") { return "rectangle.on.rectangle" }
        if mime.hasPrefix("video/") { return "film" }
        if mime.hasPrefix("audio/") { return "waveform" }
        return "doc"
    }
}
struct ReviewVersion: Codable, Hashable, Identifiable {
    let n: Int
    let taskId: Int
    let at: Double
    let seconds: Int
    let summary: String
    let result: String
    let files: [ReviewFile]
    var links: ReviewLinks?
    let commits: [String]
    let branches: [String]
    var id: Int { n }
    var date: Date { Date(timeIntervalSince1970: at / 1000) }
}
struct ReviewComment: Codable, Hashable {
    let at: Double
    let by: String                // me / xiaozhuo
    let kind: String              // change / approve / note
    let version: Int
    let text: String
    let taskId: Int
    var date: Date { Date(timeIntervalSince1970: at / 1000) }
}
struct ReviewItem: Codable, Hashable, Identifiable {
    let id: String
    var kind: String?             // review / decision（舊版沒有）
    let title: String
    let source: String
    let status: String
    let statusText: String
    let fixing: Bool
    let fixingTask: Int
    let created: Double
    let updated: Double
    let version: Int
    let summary: String
    let versions: [ReviewVersion]
    let comments: [ReviewComment]
}

// 成果的網址：電腦可能給字串，也可能給 {url, label}（舊版伺服器還會送來 "[object Object]" 這種壞掉的字串）。
// 有 label 顯示 label、點了開 url；解不出 http(s) 網址的那一項不顯示。
struct ReviewLink: Codable, Hashable {
    var url: String
    var label: String?

    init(url: String, label: String? = nil) { self.url = url; self.label = label }
    private enum Keys: String, CodingKey { case url, label, title, href }
    init(from decoder: Decoder) throws {
        if let s = try? decoder.singleValueContainer().decode(String.self) { url = s; label = nil; return }
        let c = try decoder.container(keyedBy: Keys.self)
        url = (try? c.decode(String.self, forKey: .url)) ?? (try? c.decode(String.self, forKey: .href)) ?? ""
        let l = (try? c.decode(String.self, forKey: .label)) ?? (try? c.decode(String.self, forKey: .title))
        label = l?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false ? l : nil
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        try c.encode(url, forKey: .url)
        try c.encodeIfPresent(label, forKey: .label)
    }
    // 只接受有主機名稱的 http / https 網址
    var target: URL? {
        let t = url.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let u = URL(string: t), let scheme = u.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = u.host, !host.isEmpty else { return nil }
        return u
    }
    var title: String { label ?? url.trimmingCharacters(in: .whitespacesAndNewlines) }
}

// 網址清單：其中一項格式不對（例如數字、缺 url）就略過那一項，不會讓整件讀不出來。
struct ReviewLinks: Codable, Hashable {
    var items: [ReviewLink]
    init(_ items: [ReviewLink]) { self.items = items }
    private struct Skip: Decodable { init(from decoder: Decoder) throws {} }
    init(from decoder: Decoder) throws {
        var list: [ReviewLink] = []
        if var c = try? decoder.unkeyedContainer() {
            while !c.isAtEnd {
                if let l = try? c.decode(ReviewLink.self) { list.append(l) } else { _ = try? c.decode(Skip.self) }
            }
        }
        items = list
    }
    func encode(to encoder: Encoder) throws { var c = encoder.unkeyedContainer(); try c.encode(contentsOf: items) }
    // 畫面上要顯示的：解得出網址的，重複的只留一個
    var shown: [ReviewLink] {
        var seen = Set<String>()
        return items.filter { l in guard let u = l.target, !seen.contains(u.absoluteString) else { return false }; seen.insert(u.absoluteString); return true }
    }
}

// 狀態的圖示：形狀都不一樣，一定配文字
enum ReviewStatus {
    static func symbol(_ status: String, fixing: Bool, decision: Bool = false) -> String {
        if fixing { return "hammer" }
        if decision && status == "pending" { return "questionmark.bubble" }      // 要你決定：問號，不跟待驗收的眼睛一樣
        switch status {
        case "pending": return "eye"
        case "approved": return "checkmark.seal"
        case "changes": return "pencil.and.outline"
        default: return "questionmark.circle"
        }
    }
}

struct ReviewStatusLabel: View {
    let status: String
    let text: String
    let fixing: Bool
    var decision = false
    var body: some View {
        Label(text, systemImage: ReviewStatus.symbol(status, fixing: fixing, decision: decision))
            .lineLimit(1)
            .font(.caption.weight(.semibold))
            .padding(.horizontal, 8).padding(.vertical, 3)
            .overlay(Capsule().strokeBorder(style: StrokeStyle(lineWidth: 1, dash: status == "pending" && !fixing ? [] : [3, 2])))
            .accessibilityLabel("狀態：\(text)")
    }
}

extension Api {
    func reviews() async throws -> ReviewList { try JSONDecoder().decode(ReviewList.self, from: try await request("GET", "/phone/reviews", timeout: 20)) }
    func review(_ id: String) async throws -> ReviewItem {
        struct R: Decodable { let item: ReviewItem }
        return try JSONDecoder().decode(R.self, from: try await request("GET", "/phone/reviews/" + Api.enc(id), timeout: 20)).item
    }
    struct ReviewAction: Decodable { let ok: Bool; let item: ReviewItem; let message: String }
    func approveReview(_ id: String) async throws -> ReviewAction {
        try JSONDecoder().decode(ReviewAction.self, from: try await request("POST", "/phone/reviews/\(Api.enc(id))/approve", body: Data("{}".utf8)))
    }
    // 一次通過好幾件（勾選的、或整個資料夾的）。伺服器只會過「待驗收、不在修改中、不是要你決定」的，其他放在 skipped。
    // 中間的 Cloudflare 偶爾回 502/503/504（請求沒送到電腦）：等一下再送一次。
    // 重送是安全的：電腦只會通過還在待驗收的，第一次其實有過的會回「之前就通過了」，這裡算成通過。
    func approveReviews(_ ids: [String]) async throws -> ReviewBatchResult {
        let body = try JSONSerialization.data(withJSONObject: ["ids": ids])
        do {
            do {
                return try JSONDecoder().decode(ReviewBatchResult.self, from: try await request("POST", "/phone/reviews/approve", body: body))
            } catch let e as ApiError where [502, 503, 504].contains(e.status) {
                try await Task.sleep(nanoseconds: 1_500_000_000)
                var r = try JSONDecoder().decode(ReviewBatchResult.self, from: try await request("POST", "/phone/reviews/approve", body: body))
                let again = r.skipped.filter { $0.why == "之前就通過了" }
                r.approved += again.map { $0.id }
                r.skipped.removeAll { $0.why == "之前就通過了" }
                return r
            }
        } catch let e as ApiError where e.status == 404 {
            throw ApiError(message: "這台電腦的小桌還沒更新，不能一次通過，請一件一件按", status: 404)
        }
    }
    func commentReview(_ id: String, text: String) async throws -> ReviewAction {
        try JSONDecoder().decode(ReviewAction.self, from: try await request("POST", "/phone/reviews/\(Api.enc(id))/comment",
                                                                           body: try JSONSerialization.data(withJSONObject: ["text": text])))
    }
    // 成果檔案：每次都重新下載（改過的新版本會蓋掉舊的），放在 Caches/reviews/<件>/<檔>/<原檔名>
    func reviewFile(_ id: String, _ f: ReviewFile) async throws -> URL {
        let safe = f.name.replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: ":", with: "_")
        let dest = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("reviews/\(id)/\(f.fid)", isDirectory: true).appendingPathComponent(safe.isEmpty ? "file" : safe)
        let path = "/phone/reviews/\(Api.enc(id))/files/\(Api.enc(f.fid))"
        var r = URLRequest(url: URL(string: base + path)!, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 300)
        r.setValue(try auth("GET", path, Data()), forHTTPHeaderField: "XiaoZhuo-Auth")
        let (tmp, resp) = try await URLSession.shared.download(for: r)
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        if code != 200 {
            struct E: Decodable { let error: String }
            let msg = (try? Data(contentsOf: tmp)).flatMap { try? JSONDecoder().decode(E.self, from: $0).error } ?? "下載失敗（\(code)）"
            throw ApiError(message: msg, status: code)
        }
        try FileManager.default.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? FileManager.default.removeItem(at: dest)
        try FileManager.default.moveItem(at: tmp, to: dest)
        return dest
    }
}

// ── 清單 ─────────────────────────────────────────────────────
// 一件（哪台電腦的哪一件）
struct ReviewEntry: Identifiable, Hashable {
    let c: ComputerModel
    let row: ReviewRow
    var id: String { c.id + "|" + row.id }
    var group: String { row.group ?? "其他" }
    static func == (a: ReviewEntry, b: ReviewEntry) -> Bool { a.id == b.id && a.row == b.row }
    func hash(into h: inout Hasher) { h.combine(id) }
}
// 主題資料夾（點進去用名稱找，資料更新時跟著變）
struct ReviewFolderRef: Hashable { let name: String }

@MainActor
enum ReviewData {
    static func entries(_ model: AppModel, _ extras: Extras, _ pick: (ReviewRow) -> Bool) -> [ReviewEntry] {
        var all: [ReviewEntry] = []
        for c in model.computers { for r in extras.reviews[c.id]?.items ?? [] where pick(r) { all.append(ReviewEntry(c: c, row: r)) } }
        return all.sorted { $0.row.updated > $1.row.updated }
    }
    // 伺服器有給主題才分資料夾；舊版的電腦全部沒有 group → 平鋪
    static func hasGroups(_ model: AppModel, _ extras: Extras) -> Bool {
        model.computers.contains { c in (extras.reviews[c.id]?.items ?? []).contains { $0.group != nil } }
    }
    // 一次通過：照電腦分開送，每台只送那台的編號。回傳給人看的結果。
    static func approve(_ list: [ReviewEntry], _ extras: Extras) async -> String {
        var ok = 0, skipped = 0
        var errors: [String] = []
        let byComputer = Dictionary(grouping: list, by: { $0.c.id })
        for (_, es) in byComputer {
            guard let c = es.first?.c else { continue }
            do {
                let r = try await c.api.approveReviews(es.map { $0.row.id })
                ok += r.approved.count
                skipped += r.skipped.count
            } catch { errors.append("\(c.info.name)：\(Extras.message(error))") }
            await extras.refreshReviews(c)
        }
        var msg = ok > 0 ? "已通過 \(ok) 件。" : "沒有通過任何一件。"
        if skipped > 0 { msg += "\n有 \(skipped) 件沒有一起通過（要你決定的事、正在修改的、或狀態已經變了），請點進去單獨處理。" }
        if !errors.isEmpty { msg += "\n" + errors.joined(separator: "\n") }
        return msg
    }
}

struct ReviewView: View {
    @Environment(AppModel.self) private var model
    @State private var extras = Extras.shared
    @State private var showApproved = false
    @State private var confirmFolder: ReviewFolderRef?
    @State private var busy = false
    @State private var message: String?
    @State private var debugFolder: ReviewFolderRef?

    typealias Entry = ReviewEntry

    private func entries(_ pick: (ReviewRow) -> Bool) -> [Entry] { ReviewData.entries(model, extras, pick) }

    // 資料夾：有待驗收或修改中的主題，有待驗收的排前面，再照最近更新
    struct Folder: Identifiable { let name: String; let items: [Entry]; var id: String { name } }
    private func folders(_ active: [Entry]) -> [Folder] {
        let g = Dictionary(grouping: active, by: { $0.group })
        return g.map { Folder(name: $0.key, items: $0.value) }.sorted { a, b in
            let wa = a.items.contains { $0.row.isWaiting }, wb = b.items.contains { $0.row.isWaiting }
            if wa != wb { return wa }
            return (a.items.map { $0.row.updated }.max() ?? 0) > (b.items.map { $0.row.updated }.max() ?? 0)
        }
    }

    var body: some View {
        let waiting = entries { $0.isWaiting }
        let working = entries { $0.isWorking }
        let done = entries { $0.status == "approved" }
        let grouped = ReviewData.hasGroups(model, extras)
        List {
            if model.computers.isEmpty {
                NoteRow(text: "還沒有配對的電腦", symbol: "desktopcomputer")
            } else if waiting.isEmpty {
                Section {
                    Label("現在沒有等你驗收的成果", systemImage: "checkmark.seal").font(.headline).padding(.vertical, 6)
                    Text("背景工作做完有成果的事會自動出現在這裡。看完可以按「通過」，或留言說要怎麼改，小桌會接著改。")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
            if grouped {
                let fs = folders(waiting + working)
                if !fs.isEmpty {
                    Section {
                        ForEach(fs) { f in
                            if f.items.count == 1, let e = f.items.first { link(e, folder: f.name) }
                            else { folderLink(f.name, f.items) }
                        }
                    } header: {
                        Text("待驗收・\(waiting.count) 件・\(fs.count) 個主題")
                    } footer: {
                        Text("點資料夾看裡面每一件；往左滑資料夾可以整個一次通過。要你決定的事不會被一次通過。")
                    }
                }
            } else {
                if !waiting.isEmpty {
                    Section("待驗收・\(waiting.count) 件") { ForEach(waiting) { e in link(e) } }
                }
                if !working.isEmpty {
                    Section("要修改・\(working.count) 件") { ForEach(working) { e in link(e) } }
                }
            }
            ForEach(model.computers) { c in
                if let e = extras.errors["reviews|" + c.id] { NoteRow(text: "\(c.info.name)：\(e)") }
                if !extras.supports("reviews", c) { NoteRow(text: "\(c.info.name) 的小桌還沒更新，沒有待驗收功能", symbol: "arrow.down.circle") }
            }
            if !done.isEmpty {
                Section {
                    DisclosureGroup(isExpanded: $showApproved) {
                        ForEach(done.prefix(30)) { e in link(e) }
                    } label: { Label("已通過・\(done.count) 件", systemImage: "checkmark.seal") }
                }
            }
        }
        .bottomRoom()
        .navigationTitle("待驗收")
        .overlay { if busy { ProgressView("送出中…").padding().background(.regularMaterial, in: RoundedRectangle(cornerRadius: 10)) } }
        .refreshable { for c in model.computers { await extras.refreshReviews(c) } }
        .navigationDestination(for: Entry.self) { e in ReviewDetailView(c: e.c, id: e.row.id) }
        .navigationDestination(for: ReviewFolderRef.self) { f in ReviewFolderView(name: f.name) }
        .navigationDestination(item: $debugFolder) { f in ReviewFolderView(name: f.name) }
        .debugHook { a, info in if a == "folder" { extras.tab = .reviews; debugFolder = ReviewFolderRef(name: info["name"] ?? "") } }
        .navigationDestination(item: $extras.openReview) { ref in
            if let c = model.computers.first(where: { $0.id == ref.computer }) { ReviewDetailView(c: c, id: ref.id) }
        }
        .alert(confirmTitle, isPresented: Binding(get: { confirmFolder != nil }, set: { if !$0 { confirmFolder = nil } })) {
            Button("先不要", role: .cancel) {}
            if let f = confirmFolder {
                let list = entries { $0.canBatchApprove && ($0.group ?? "其他") == f.name }
                Button("通過這 \(list.count) 件") { Task { await approve(list) } }
            }
        } message: { Text("每一件會各自記一筆通過。要你決定的事、正在修改的不會一起通過。") }
        .alert("待驗收", isPresented: Binding(get: { message != nil }, set: { if !$0 { message = nil } })) { Button("好") {} } message: { Text(message ?? "") }
    }

    private var confirmTitle: String {
        guard let f = confirmFolder else { return "" }
        let n = entries { $0.canBatchApprove && ($0.group ?? "其他") == f.name }.count
        return "「\(f.name)」一次通過 \(n) 件？"
    }

    private func approve(_ list: [Entry]) async {
        confirmFolder = nil
        guard !list.isEmpty else { return }
        busy = true
        defer { busy = false }
        message = await ReviewData.approve(list, extras)
    }

    private func link(_ e: Entry, folder: String? = nil) -> some View {
        NavigationLink(value: e) {
            VStack(alignment: .leading, spacing: 4) {
                if let folder { Label(folder, systemImage: "folder").font(.caption.weight(.semibold)).foregroundStyle(.secondary) }
                ReviewRowView(row: e.row, computer: model.computers.count > 1 ? e.c.info.name : nil)
            }
        }
    }

    // 一段可以自動換行的文字（圖示放在字裡），大字體時整段換行，不會被切成半個字
    private func folderCounts(_ waiting: Int, _ decisions: Int, _ working: Int) -> Text {
        var parts: [Text] = []
        if waiting > 0 { parts.append(Text("\(Image(systemName: "eye")) 待驗收 \(waiting) 件")) }
        if decisions > 0 { parts.append(Text("\(Image(systemName: "questionmark.bubble")) 要你決定 \(decisions)")) }
        if working > 0 { parts.append(Text("\(Image(systemName: "hammer")) 修改中 \(working)")) }
        return parts.enumerated().reduce(Text("")) { acc, x in x.offset == 0 ? x.element : acc + Text("　") + x.element }
    }

    private func folderLink(_ name: String, _ items: [Entry]) -> some View {
        let waiting = items.filter { $0.row.isWaiting }.count
        let decisions = items.filter { $0.row.isWaiting && $0.row.isDecision }.count
        let working = items.filter { $0.row.isWorking }.count
        let batch = items.filter { $0.row.canBatchApprove }.count
        return NavigationLink(value: ReviewFolderRef(name: name)) {
            HStack(spacing: 12) {
                Image(systemName: "folder").font(.title2).dynamicTypeSize(...DynamicTypeSize.xxxLarge).frame(width: 34)
                VStack(alignment: .leading, spacing: 4) {
                    Text(name).font(.headline).lineLimit(2)
                    // 放得下就一行，放不下（小螢幕、大字體）就一項一行，不會被切成半個字
                    folderCounts(waiting, decisions, working)
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            .padding(.vertical, 4)
            .accessibilityElement(children: .combine)
        }
        .swipeActions(edge: .trailing) {
            if batch > 0 {
                Button { confirmFolder = ReviewFolderRef(name: name) } label: { Label("全部通過", systemImage: "checkmark.seal") }
            }
        }
        .contextMenu {
            if batch > 0 {
                Button { confirmFolder = ReviewFolderRef(name: name) } label: { Label("整個資料夾通過（\(batch) 件）", systemImage: "checkmark.seal") }
            }
        }
    }
}

// ── 一個主題資料夾 ───────────────────────────────────────────
// 列出這個主題的每一件。長按某一件（或右上「選取」）進入多選，長按的那件直接勾好；勾好按下方「通過」；
// 也可以從選單整個資料夾通過。都會先確認件數。
struct ReviewFolderView: View {
    let name: String
    @Environment(AppModel.self) private var model
    @State private var extras = Extras.shared
    @State private var editMode: EditMode = .inactive
    @State private var selected = Set<String>()
    @State private var confirm: [ReviewEntry]?
    @State private var busy = false
    @State private var message: String?
    @State private var showApproved = false
    @State private var open: ReviewEntry?

    private var selecting: Bool { editMode.isEditing }

    // 長按：進入多選，並勾好這一件（要你決定的、修改中的不能一次通過，只進多選不勾）
    private func startSelecting(with e: ReviewEntry) {
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        withAnimation {
            editMode = .active
            if e.row.canBatchApprove { selected.insert(e.id) }
        }
    }
    private func entries(_ pick: (ReviewRow) -> Bool) -> [ReviewEntry] { ReviewData.entries(model, extras) { ($0.group ?? "其他") == name && pick($0) } }

    var body: some View {
        let waiting = entries { $0.isWaiting }
        let working = entries { $0.isWorking }
        let done = entries { $0.status == "approved" }
        let batchable = waiting.filter { $0.row.canBatchApprove }
        let picked = batchable.filter { selected.contains($0.id) }
        List(selection: $selected) {
            if waiting.isEmpty && working.isEmpty {
                NoteRow(text: "這個主題現在沒有等你驗收的了", symbol: "checkmark.seal")
            }
            if !waiting.isEmpty {
                Section {
                    ForEach(waiting) { e in row(e).tag(e.id).selectionDisabled(!e.row.canBatchApprove) }
                } header: { Text("待驗收・\(waiting.count) 件") } footer: {
                    if selecting { Text("勾選要通過的成果。要你決定的事不能勾，請點進去單獨處理。") }
                }
            }
            if !working.isEmpty {
                Section("要修改・\(working.count) 件") { ForEach(working) { e in row(e).tag(e.id).selectionDisabled(true) } }
            }
            if !done.isEmpty && !selecting {
                Section {
                    DisclosureGroup(isExpanded: $showApproved) {
                        ForEach(done.prefix(30)) { e in row(e, canSelect: false).selectionDisabled(true) }
                    } label: { Label("已通過・\(done.count) 件", systemImage: "checkmark.seal") }
                }
            }
        }
        .environment(\.editMode, $editMode)
        .bottomRoom()
        // 多選時把底部分頁列收起來，不然下方「全選／通過（N 件）」會被浮動的分頁列蓋住
        .toolbar(selecting ? .hidden : .visible, for: .tabBar)
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { for c in model.computers { await extras.refreshReviews(c) } }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                if !batchable.isEmpty {
                    if selecting {
                        Button("取消") { withAnimation { editMode = .inactive; selected.removeAll() } }
                    } else {
                        Menu {
                            Button { withAnimation { editMode = .active } } label: { Label("選取多件", systemImage: "checklist") }
                            Button { confirm = batchable } label: { Label("整個資料夾通過（\(batchable.count) 件）", systemImage: "checkmark.seal") }
                        } label: { Label("選取", systemImage: "checklist") }
                    }
                }
            }
            if selecting {
                ToolbarItemGroup(placement: .bottomBar) {
                    Button(picked.count == batchable.count ? "全不選" : "全選") {
                        if picked.count == batchable.count { selected.removeAll() } else { selected = Set(batchable.map { $0.id }) }
                    }
                    Spacer()
                    // 底部工具列的 Label 預設只畫圖示，看不出是「通過」；一定要顯示文字
                    Button { confirm = picked } label: { Text("\(Image(systemName: "checkmark.seal")) 通過（\(picked.count) 件）") }
                        .buttonStyle(.borderedProminent)
                        .disabled(picked.isEmpty)
                }
            }
        }
        .overlay { if busy { ProgressView("送出中…").padding().background(.regularMaterial, in: RoundedRectangle(cornerRadius: 10)) } }
        .alert("一次通過 \(confirm?.count ?? 0) 件？", isPresented: Binding(get: { confirm != nil }, set: { if !$0 { confirm = nil } })) {
            Button("先不要", role: .cancel) {}
            if let list = confirm { Button("通過這 \(list.count) 件") { Task { await approve(list) } } }
        } message: { Text("每一件會各自記一筆通過。要修改的請點進那一件留言。") }
        .alert("待驗收", isPresented: Binding(get: { message != nil }, set: { if !$0 { message = nil } })) { Button("好") {} } message: { Text(message ?? "") }
        .navigationDestination(item: $open) { e in ReviewDetailView(c: e.c, id: e.row.id) }
        .debugHook { a, info in
            if a == "select", let e = entries({ $0.canBatchApprove }).first { startSelecting(with: e) }
            if a == "batchconfirm" { confirm = entries { $0.canBatchApprove } }
            if a == "cancelselect" { editMode = .inactive; selected.removeAll() }
            if a == "openfirst" { open = entries { $0.isWaiting }.first }
        }
    }

    // 平常：點一下打開、長按進入多選（自己處理點和長按，NavigationLink 會把長按吃掉）。多選中：交給 List 勾選。
    @ViewBuilder private func row(_ e: ReviewEntry, canSelect: Bool = true) -> some View {
        let content = ReviewRowView(row: e.row, computer: model.computers.count > 1 ? e.c.info.name : nil)
        if selecting {
            content
        } else {
            HStack(spacing: 8) {
                content
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
            }
            .contentShape(Rectangle())
            .onTapGesture { open = e }
            .onLongPressGesture(minimumDuration: 0.4) { if canSelect { startSelecting(with: e) } else { open = e } }
            .accessibilityAddTraits(.isButton)
            .accessibilityAction(named: "選取多件") { if canSelect { startSelecting(with: e) } }
        }
    }

    private func approve(_ list: [ReviewEntry]) async {
        confirm = nil
        guard !list.isEmpty else { return }
        busy = true
        defer { busy = false }
        message = await ReviewData.approve(list, extras)
        selected.removeAll()
        editMode = .inactive
    }
}

struct ReviewRowView: View {
    let row: ReviewRow
    let computer: String?
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            AdaptiveStack(vAlign: .firstTextBaseline) {
                Text(row.title).font(.headline).lineLimit(3)
                FlexSpace(minLength: 6)
                ReviewStatusLabel(status: row.status, text: row.statusText, fixing: row.fixing, decision: row.isDecision)
            }
            // 保留換行（空行併掉省空間），最多五行
            Text(verbatim: SummaryLayout.preview(row.summary)).font(.subheadline).foregroundStyle(.secondary).lineSpacing(2).lineLimit(5)
            AdaptiveStack(spacing: 10) {
                Label(row.source, systemImage: "person.crop.circle").layoutPriority(-1)
                Text(row.finishedDate, format: .dateTime.month().day().hour().minute()).fixedSize()
                if row.version > 1 { Label("第 \(row.version) 版", systemImage: "clock.arrow.circlepath").fixedSize() }
                if row.files > 0 { Label("\(row.files)", systemImage: "paperclip").fixedSize().accessibilityLabel("\(row.files) 個檔案") }
                if let computer { Text(computer) }
            }
            .font(.caption).foregroundStyle(.secondary).lineLimit(1)
        }
        .padding(.vertical, 4)
    }
}

// ── 單一件 ───────────────────────────────────────────────────
struct ReviewDetailView: View {
    let c: ComputerModel
    let id: String
    @State private var item: ReviewItem?
    @State private var shown: Int = 0                 // 看第幾版（0 = 最新）
    @State private var error: String?
    @State private var busy = false
    @State private var writing = false
    @State private var confirmApprove = false
    @State private var message: String?
    @State private var preview: URL?
    @State private var loadingFile: String?
    @State private var showResult = false
    @State private var extras = Extras.shared

    private var version: ReviewVersion? {
        guard let i = item else { return nil }
        return i.versions.first { $0.n == shown } ?? i.versions.last
    }

    var body: some View {
        ScrollViewReader { proxy in
        List {
            if let e = error { NoteRow(text: e) }
            if let i = item, let v = version {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(i.title).font(.title3.bold())
                        ReviewStatusLabel(status: i.status, text: i.statusText, fixing: i.fixing, decision: i.kind == "decision")
                        AdaptiveStack(spacing: 10) {
                            Label(i.source, systemImage: "person.crop.circle")
                            Text(v.date, format: .dateTime.month().day().hour().minute())
                        }
                        .font(.caption).foregroundStyle(.secondary)
                    }
                    if i.versions.count > 1 {
                        Picker("版本", selection: $shown) {
                            ForEach(i.versions) { x in Text("第 \(x.n) 版").tag(x.n) }
                        }
                        .pickerStyle(.segmented)
                    }
                }
                Section("摘要") {
                    SummaryText(text: v.summary).padding(.vertical, 4)
                }
                actions(i)
                if !v.files.isEmpty {
                    Section("成果檔案・點一下預覽") {
                        ForEach(v.files) { f in fileRow(i, f) }
                    }
                }
                if let links = v.links?.shown, !links.isEmpty {
                    Section("網址") {
                        ForEach(links, id: \.self) { l in
                            if let url = l.target {
                                Link(destination: url) {
                                    Label {
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(l.title).lineLimit(2)
                                            if l.label != nil { Text(url.host ?? "").font(.caption).foregroundStyle(.secondary).lineLimit(1) }
                                        }
                                    } icon: { Image(systemName: "link") }
                                }
                                .accessibilityHint("用瀏覽器打開")
                            }
                        }
                    }
                }
                if !v.commits.isEmpty || !v.branches.isEmpty {
                    Section("程式碼") {
                        ForEach(v.commits, id: \.self) { h in copyRow("commit \(h)", value: h, symbol: "number") }
                        ForEach(v.branches, id: \.self) { b in copyRow("分支 \(b)", value: b, symbol: "arrow.triangle.branch") }
                    }
                }
                Section {
                    Button { showResult = true } label: { Label("看完整結果（第 \(v.n) 版）", systemImage: "doc.plaintext") }
                }
                if !i.comments.isEmpty {
                    Section("留言和紀錄") {
                        ForEach(Array(i.comments.enumerated()), id: \.offset) { _, cm in commentRow(cm) }
                    }
                }
            } else if error == nil {
                ProgressView("讀取中…").frame(maxWidth: .infinity)
            }
            Color.clear.frame(height: 1).listRowBackground(Color.clear).id("end")
        }
        .debugHook { a, _ in
            if a == "bottom" { proxy.scrollTo("end", anchor: .bottom) }
            if a == "approve" { confirmApprove = true }
        }
        }
        .bottomRoom()
        // 從多選（會收起分頁列）的資料夾點進來時，確定分頁列和它佔的空間都回來，最下面的內容不會被蓋住
        .toolbar(.visible, for: .tabBar)
        .navigationTitle("驗收")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
        .quickLookPreview($preview)
        .sheet(isPresented: $writing) {
            if let i = item { WriteChange(title: i.title) { text in await comment(text) } }
        }
        .sheet(isPresented: $showResult) {
            if let v = version { FullResult(title: "第 \(v.n) 版的完整結果", text: v.result) }
        }
        // 標準的確認對話框（畫面正中間），不會像 confirmationDialog 在 iOS 26 變成貼在標題上的泡泡、把標題蓋住
        .alert("這件通過驗收？", isPresented: $confirmApprove) {
            Button("先不要", role: .cancel) {}
            Button("通過") { Task { await approve() } }
        } message: { Text(item?.title ?? "") }
        .alert("待驗收", isPresented: Binding(get: { message != nil }, set: { if !$0 { message = nil } })) { Button("好") {} } message: { Text(message ?? "") }
    }

    @ViewBuilder private func actions(_ i: ReviewItem) -> some View {
        Section {
            if busy { ProgressView("送出中…") }
            else if i.fixing {
                Label("正在照你的留言修改（背景工作 #\(i.fixingTask)），改好會回到待驗收並通知你", systemImage: "hammer")
                Button { writing = true } label: { Label("再補一句修改意見", systemImage: "text.bubble") }
            } else {
                AdaptiveStack(spacing: 10) {
                    if i.status != "approved" {
                        Button { confirmApprove = true } label: { Label("通過", systemImage: "checkmark.seal").frame(maxWidth: .infinity) }
                            .buttonStyle(.borderedProminent)
                    }
                    Button { writing = true } label: { Label("留言要修改", systemImage: "pencil.and.outline").frame(maxWidth: .infinity) }
                        .buttonStyle(.bordered)
                }
            }
        } footer: {
            if !i.fixing && i.status != "approved" { Text("留言後小桌會開一件背景工作照你的意見改，改好同一件會多一個版本。") }
        }
    }

    private func fileRow(_ i: ReviewItem, _ f: ReviewFile) -> some View {
        Button { Task { await open(i, f) } } label: {
            HStack(spacing: 10) {
                Image(systemName: f.symbol).font(.title3).frame(width: 30)
                VStack(alignment: .leading, spacing: 2) {
                    Text(f.name).font(.subheadline.bold()).lineLimit(2)
                    HStack(spacing: 4) {
                        Text(f.sizeText)
                        if loadingFile == f.fid { ProgressView().controlSize(.mini); Text("下載中") }
                        else if !f.ok { Image(systemName: "xmark.octagon"); Text("檔案已經不在了") }
                        else { Image(systemName: "eye"); Text("點一下預覽") }
                    }
                    .font(.caption).foregroundStyle(.secondary)
                }
            }
        }
        .buttonStyle(.plain)
        .disabled(!f.ok || loadingFile != nil)
    }

    private func copyRow(_ text: String, value: String, symbol: String) -> some View {
        Label(text, systemImage: symbol).font(.subheadline.monospaced()).textSelection(.enabled)
            .contextMenu { Button { UIPasteboard.general.string = value } label: { Label("拷貝", systemImage: "doc.on.doc") } }
    }

    private func commentRow(_ cm: ReviewComment) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            AdaptiveStack(spacing: 6) {
                Label(cm.by == "me" ? (cm.kind == "approve" ? "你按了通過" : "你的修改意見") : "小桌",
                      systemImage: cm.by == "me" ? (cm.kind == "approve" ? "checkmark.seal" : "person.fill") : "info.circle")
                if cm.version > 0 { Text("・第 \(cm.version) 版").fixedSize() }
                FlexSpace(minLength: 4)
                Text(cm.date, format: .dateTime.month().day().hour().minute()).fixedSize()
            }
            .font(.caption).foregroundStyle(.secondary)
            if cm.kind != "approve" { Text(cm.text).font(.subheadline).textSelection(.enabled) }
        }
    }

    private func load() async {
        do {
            let i = try await c.api.review(id)
            if item == nil || shown == 0 || item?.versions.count != i.versions.count { shown = i.versions.last?.n ?? 1 }
            item = i
            error = nil
        } catch { self.error = Extras.message(error) }
    }

    private func open(_ i: ReviewItem, _ f: ReviewFile) async {
        loadingFile = f.fid
        defer { loadingFile = nil }
        do { preview = try await c.api.reviewFile(i.id, f) } catch { message = "打不開「\(f.name)」：\(Extras.message(error))" }
    }

    private func approve() async {
        busy = true
        defer { busy = false }
        do { item = try await c.api.approveReview(id).item; message = "已通過。"; await extras.refreshReviews(c) }
        catch { message = "沒送出去：" + Extras.message(error) }
    }

    private func comment(_ text: String) async {
        busy = true
        defer { busy = false }
        do {
            let r = try await c.api.commentReview(id, text: text)
            item = r.item
            message = r.message
            await extras.refreshReviews(c)
        } catch { message = "沒送出去：" + Extras.message(error) }
    }
}

// 留言要修改：寫完按送出
struct WriteChange: View {
    let title: String
    let send: (String) async -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var sending = false
    @FocusState private var focus: Bool

    var body: some View {
        NavigationStack {
            Form {
                Section("要修改的成果") { Text(title) }
                Section {
                    TextField("例如：表格改成橫的，結論放第一頁", text: $text, axis: .vertical).lineLimit(4...12).focused($focus)
                } footer: { Text("送出後小桌會帶著原本的成果和你的留言，開一件背景工作接著改。") }
            }
            .navigationTitle("留言要修改")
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

// 完整結果：可以選取部分文字拷貝
struct FullResult: View {
    let title: String
    let text: String
    @Environment(\.dismiss) private var dismiss
    @State private var selected = ""
    var body: some View {
        NavigationStack {
            SelectableText(text: text.isEmpty ? "（沒有結果）" : text, selected: $selected)
                .padding(.horizontal, 8)
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("完成") { dismiss() } }
                    ToolbarItem(placement: .primaryAction) {
                        Button { UIPasteboard.general.string = selected.isEmpty ? text : selected } label: {
                            Label(selected.isEmpty ? "拷貝全部" : "拷貝選取的", systemImage: "doc.on.doc")
                        }
                    }
                }
        }
    }
}
