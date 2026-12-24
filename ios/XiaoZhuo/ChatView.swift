import AVFoundation
import PhotosUI
import QuickLook
import SwiftUI
import UniformTypeIdentifiers

struct ChatView: View {
    @Bindable var c: ComputerModel
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var photos: [PhotosPickerItem] = []
    @State private var staged: [LocalFile] = []
    @State private var showPhotos = false
    @State private var showFiles = false
    @State private var preview: URL?
    @State private var confirmUnpair = false
    @State private var recorder = VoiceRecorder()
    @State private var note: String?
    @FocusState private var typingFocus: Bool
    @Environment(\.scenePhase) private var phase
    @State private var draft: ChatDraftStore
    @State private var draftLoaded = false
    @State private var watching = false        // 這次畫面開著時送出的，結果看 pending
    @State private var restored: String?       // 重開後救回輸入框的文字（送到了就拿掉）
    @State private var restoredBase = ""
    @State private var composerFrame: CGRect = .zero
    @State private var replying: ReplyRef?      // 右滑選好要回覆的那則（輸入框上方顯示）
    @State private var jumpTo: Int?             // 點引用框：要捲過去的原訊息
    @State private var flash: Int?              // 捲過去之後短暫標亮的那則
    @State private var atBottom = true          // 目前停在最底下（新訊息才跟著捲；往上看舊訊息時不拉回去）
    @State private var farFromBottom = false    // 往上捲超過大約一個畫面高（顯示「回到最新訊息」按鈕）
    @State private var seenSeq = 0              // 停在底部時看過的最後一則；之後進來的算新訊息
    @State private var jumpFrame: CGRect = .zero
    @State private var credTyping: String?      // 正在填哪張帳密卡片的哪一欄
    @State private var extras = Extras.shared
    @State private var credDrafts = CredDrafts()       // 帳密卡片填到一半的值，只在記憶體
    @State private var credFrames: [String: CGRect] = [:]
    @State private var credFlash: String?

    init(c: ComputerModel) {
        self.c = c
        _draft = State(initialValue: ChatDraftStore(computer: c.id))
    }

    var body: some View {
        // 訊息清單佔滿整個畫面；上方的「工作進行中」橫幅和下方的輸入區用 safeAreaInset 疊在上下，
        // 清單會自動讓開（不會被標題、橫幅蓋住頂端，捲到最底也看得到完整的最後一則）。
        messageList
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .safeAreaInset(edge: .top, spacing: 0) { TasksBadge(c: c) }
            .safeAreaInset(edge: .bottom, spacing: 0) { bottomArea }
        .background(KeyboardDismissOnTap(keep: [composerFrame, jumpFrame] + credFrames.values))
        .onAppear { loadDraft() }
        .onDisappear { draft.flush(); credDrafts.wipeAll() }
        .onChange(of: text) { _, t in draft.typed(t) }
        .onChange(of: c.pending.map(\.id)) { checkSent() }
        .onChange(of: phase) { _, p in if p != .active { draft.flush() } }
        .navigationTitle(c.info.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                VStack(spacing: 0) {
                    Text(c.info.name).font(.headline).lineLimit(1)
                    // 標題列裡的 Label 預設只畫圖示；連線狀態一定要有文字（不能只靠圖示或顏色）
                    Group {
                        if c.netWaiting && c.conn == .online {
                            Label("電腦\(waitingNetText)", systemImage: "wifi.exclamationmark")
                        } else {
                            ConnLabel(conn: c.conn)
                        }
                    }
                    .labelStyle(.titleAndIcon).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                }
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            }
            ToolbarItemGroup(placement: .primaryAction) {
                Button { c.startCall() } label: { Label("通話", systemImage: "phone.fill") }
                Menu {
                    Button { c.reconnectNow() } label: { Label("重新連線", systemImage: "arrow.clockwise") }
                    Button(role: .destructive) { confirmUnpair = true } label: { Label("取消配對這台電腦", systemImage: "link.badge.plus") }
                } label: { Label("更多", systemImage: "ellipsis.circle") }
            }
        }
        .onAppear { c.markRead() }
        .refreshable { await c.sync(); await extras.refreshCreds(c) }
        .quickLookPreview($preview)
        .fullScreenCover(item: $c.call) { s in CallView(s: s) }
        .photosPicker(isPresented: $showPhotos, selection: $photos, maxSelectionCount: 10, matching: .any(of: [.images, .videos]))
        .onChange(of: photos) { _, items in
            guard !items.isEmpty else { return }
            photos = []
            Task { await stagePhotos(items) }
        }
        .fileImporter(isPresented: $showFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { r in
            if case .success(let urls) = r { stageFiles(urls) }
        }
        .alert("取消跟「\(c.info.name)」的配對？", isPresented: $confirmUnpair) {
            Button("取消配對", role: .destructive) { Task { await model.remove(c); draft.discardAll(); dismiss() } }
            Button("先不要", role: .cancel) {}
        } message: { Text("這支手機就不能再連到這台電腦的小桌，聊天紀錄也會從手機上刪掉。之後要再用就重新配對。") }
        .alert(note ?? "", isPresented: Binding(get: { note != nil }, set: { if !$0 { note = nil } })) { Button("好") {} }
    }

    // 輸入框上方的錯誤、快速回覆，加上輸入列
    private var bottomArea: some View {
        VStack(spacing: 0) {
            if let e = c.lastError, c.conn != .online {
                Label(e, systemImage: "exclamationmark.triangle").font(.footnote).lineLimit(3)
                    .padding(8).frame(maxWidth: .infinity, alignment: .leading)
                    .background(.thinMaterial)
            }
            if !c.lastQuick.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack {
                        ForEach(c.lastQuick, id: \.self) { q in
                            Button(q) { c.send(text: q) }.buttonStyle(.bordered).controlSize(.large)
                        }
                    }
                    .padding(.horizontal, 12)
                }
                .padding(.top, 6)
                .background(.bar)
            }
            composer
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { composerFrame = $0 }
        }
    }

    private var messageList: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(spacing: 10) {
                LazyVStack(spacing: 10) {
                    Color.clear.frame(height: 1).id("top")
                    ForEach(ChatEntry.merge(c.messages, extras.creds[c.id]?.recent ?? [])) { e in entryRow(e) }
                    ForEach(c.pending) { p in PendingRow(p: p, c: c) }
                    ForEach(ShareQueue.shared.jobs(for: c.info.computerId)) { j in
                        HStack { Spacer(minLength: 48); ShareJobCard(job: j) }.padding(.horizontal)
                    }
                    if c.typing {
                        Label("小桌正在處理…", systemImage: "ellipsis.bubble").font(.subheadline).foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal)
                    }
                }
                // 帳密卡片不放在延遲排版的清單裡：捲出畫面時輸入框才不會被收掉、收鍵盤時畫面也不會亂跳
                ForEach(openCreds) { r in credRow(r, proxy) }
                Color.clear.frame(height: 1).id("bottom")
                    // iOS 17 沒有捲動位置的回報，用最底下這條線有沒有在畫面上來判斷
                    .onAppear { if #unavailable(iOS 18.0) { atBottom = true } }
                    .onDisappear { if #unavailable(iOS 18.0) { atBottom = false } }
                }
                .padding(.vertical, 10)
            }
            .scrollDismissesKeyboard(.interactively)
            .chatBottomAnchor()
            .trackAtBottom($atBottom)
            .trackFarFromBottom($farFromBottom)
            // 右下角、輸入區上方的「回到最新訊息」按鈕（清單的範圍不含下方輸入區，所以不會蓋到輸入框和按鈕）
            .overlay(alignment: .bottomTrailing) {
                ZStack {
                    if showJump {
                        jumpButton(proxy)
                            .padding(.trailing, 14)
                            .padding(.bottom, 12)
                            .transition(.scale(scale: 0.6).combined(with: .opacity))
                    }
                }
                .animation(.easeOut(duration: 0.2), value: showJump)
            }
            .onChange(of: atBottom) { _, now in if now { markSeen() } }
            .onAppear {
                markSeen()
                proxy.scrollTo("bottom", anchor: .bottom)
                // 清單是延遲排版的，第一次算出來的高度不準；等排好再捲一次，打開就停在最後一則
                Task { @MainActor in
                    try? await Task.sleep(nanoseconds: 150_000_000)
                    proxy.scrollTo("bottom", anchor: .bottom)
                }
            }
            // 新訊息、「正在處理」：只有本來就停在最底下才跟著捲；使用者往上看舊訊息時不把畫面拉回去
            .onChange(of: c.messages.count) { follow(proxy); c.markRead(); checkSent(); if atBottom { markSeen() } }
            .onChange(of: c.messages.last?.text) { follow(proxy, animated: false) }
            // 自己剛送出（待送多一則）一定捲到底，讓人看到送出去的那則
            .onChange(of: c.pending.count) { old, new in follow(proxy, force: new > old) }
            .onChange(of: c.typing) { follow(proxy) }
            // 帳密卡片多一張：除非正在往上看很舊的訊息，不然捲到它（卡片很高，排進來的當下就不算「停在最底下」了，不能只看 atBottom）；
            // 處理掉的把填到一半的值清掉
            .onChange(of: openCreds.map(\.id)) { old, ids in
                credDrafts.keep(only: Set(ids))
                let added = ids.contains { !old.contains($0) }
                follow(proxy, force: added && !farFromBottom && !typingFocus)
                guard added, !farFromBottom, !typingFocus else { return }
                Task { @MainActor in try? await Task.sleep(nanoseconds: 350_000_000); follow(proxy, force: true) }     // 延遲排版，再補一次
            }
            .onChange(of: extras.credFocus, initial: true) { _, f in if let f, f.computer == c.id { Task { await goCred(f, proxy) } } }
            // 選了要回覆的那則、輸入框變高時，最後一則跟著往上推，不會被蓋住
            .onChange(of: replying) { if replying != nil { withAnimation { proxy.scrollTo("bottom", anchor: .bottom) } } }
            .onChange(of: jumpTo) { _, seq in scrollAndFlash(seq, proxy) }
            .debugHook { a, info in
                if a == "reply", let s = Int(info["seq"] ?? ""), let m = c.messages.first(where: { $0.seq == s }) { startReply(m) }
                if a == "bottom" { proxy.scrollTo("bottom", anchor: .bottom) }
                if a == "top" { proxy.scrollTo("top", anchor: .top) }
                if a == "dismisskb" { typingFocus = false }
            }
        }
    }

    // 還沒填的帳密表單，舊的在上面
    private var openCreds: [CredRequest] { (extras.creds[c.id]?.requests ?? []).sorted { $0.at < $1.at } }

    @ViewBuilder private func entryRow(_ e: ChatEntry) -> some View {
        switch e {
        case .message(let m): messageRow(m)
        case .cred(let d): CredDoneCard(d: d, flashing: credFlash == d.id).id("cred-" + d.id)
        }
    }

    private func credRow(_ r: CredRequest, _ proxy: ScrollViewProxy) -> some View {
        CredCard(c: c, req: r, drafts: credDrafts, flashing: credFlash == r.id, onFocus: { k in
            credTyping = k.map { r.id + "/" + $0 }
            guard let now = credTyping else { return }
            // 鍵盤升起來以後把「送出」那排捲到輸入區上方，不會被鍵盤蓋住
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: 450_000_000)
                if credTyping == now { withAnimation { proxy.scrollTo("credActions-" + r.id, anchor: .bottom) } }
            }
        })
            .id("cred-" + r.id)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { credFrames[r.id] = $0 }
            .onDisappear { credFrames[r.id] = nil }
    }

    // 從推播、待辦事項點過來：等表單清單拿到了，捲到那張卡片並短暫加粗外框。
    private func goCred(_ f: CredFocus, _ proxy: ScrollViewProxy) async {
        for _ in 0..<80 {
            guard extras.credFocus == f else { return }
            let l = extras.creds[c.id]
            let id = f.id.isEmpty ? openCreds.first?.id : f.id
            if let id, openCreds.contains(where: { $0.id == id }) || l?.recent?.contains(where: { $0.id == id }) == true {
                extras.credFocus = nil
                credFlash = id
                // 清單是延遲排版的，第一次可能停不準，等一下再捲一次
                for wait: UInt64 in [250_000_000, 350_000_000] {
                    try? await Task.sleep(nanoseconds: wait)
                    withAnimation { proxy.scrollTo("cred-" + id, anchor: .center) }
                }
                try? await Task.sleep(nanoseconds: 1_600_000_000)
                if credFlash == id { credFlash = nil }
                return
            }
            try? await Task.sleep(nanoseconds: 250_000_000)
        }
        if extras.credFocus == f { extras.credFocus = nil }
    }

    private func messageRow(_ m: Message) -> some View {
        let isFlashing: Bool = flash == m.seq
        let onReply: () -> Void = { startReply(m) }
        let onJump: (Int) -> Void = { seq in jump(to: seq) }
        let onOpen: (FileRef) -> Void = { f in open(f) }
        return MessageRow(m: m, c: c, open: onOpen, flashing: isFlashing, reply: onReply, jump: onJump)
            .id("m\(m.seq)")
    }

    private func follow(_ proxy: ScrollViewProxy, force: Bool = false, animated: Bool = true) {
        guard force || atBottom else { return }
        if animated {
            withAnimation { proxy.scrollTo("bottom", anchor: .bottom) }
        } else {
            proxy.scrollTo("bottom", anchor: .bottom)
        }
    }

    // ── 回到最新訊息 ───────────────────────────────────────
    // iOS 18 起：往上超過約一個畫面高才出現；離底部不遠但有新訊息進來時也出現（帶數字）。
    // iOS 17 沒有捲動位置可讀，最底下那條線不在畫面上就出現。
    private var showJump: Bool {
        if credTyping != nil { return false }       // 正在填帳密時不出現，免得蓋到眼睛按鈕
        if #available(iOS 18.0, *) {
            return farFromBottom || (!atBottom && (unseen > 0 || openCreds.contains { credFrames[$0.id] == nil }))      // 有還沒填的帳密卡片在畫面外也提示
        }
        return !atBottom
    }

    // 往上看舊訊息時才進來的對方訊息數（自己送的不算）
    private var unseen: Int {
        c.messages.reversed().prefix(while: { $0.seq > seenSeq }).filter { !$0.mine }.count
    }

    private func markSeen() {
        if let last = c.messages.last?.seq, last > seenSeq { seenSeq = last }
    }

    private func jumpButton(_ proxy: ScrollViewProxy) -> some View {
        let n = unseen
        let badge: String = n > 99 ? "99+" : String(n)
        let spoken: String = n > 0 ? "\(n) 則新訊息" : ""
        return Button { jumpToLatest(proxy) } label: {
            Image(systemName: "arrow.down")
                .font(.system(size: 20, weight: .semibold))
                .foregroundStyle(Color.primary)
                .frame(width: 48, height: 48)
                // 實心底：淺色模式白、深色模式深灰，加細框和陰影，疊在訊息上也看得清楚
                .background(Circle().fill(Color(.secondarySystemGroupedBackground)))
                .overlay(Circle().strokeBorder(Color.secondary.opacity(0.45), lineWidth: 1))
                .shadow(color: .black.opacity(0.25), radius: 4, y: 2)
                .overlay(alignment: .topTrailing) {
                    if n > 0 {
                        // 新訊息數用文字顯示（不只靠顏色）
                        Text(verbatim: badge)
                            .font(.caption.bold().monospacedDigit())
                            .foregroundStyle(Color.white)
                            .padding(.horizontal, 6)
                            .frame(minWidth: 22, minHeight: 22)
                            .background(Capsule().fill(Color.accentColor))
                            .overlay(Capsule().strokeBorder(Color(.systemBackground), lineWidth: 2))
                            .offset(x: 6, y: -6)
                            .dynamicTypeSize(...DynamicTypeSize.xxLarge)
                    }
                }
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("回到最新訊息")
        .accessibilityValue(spoken)
        .accessibilityIdentifier("jumpToLatest")
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { jumpFrame = $0 }
        .onDisappear { jumpFrame = .zero }
    }

    private func jumpToLatest(_ proxy: ScrollViewProxy) {
        markSeen()
        withAnimation(.easeInOut(duration: 0.35)) { proxy.scrollTo("bottom", anchor: .bottom) }
        // 清單是延遲排版的，從很上面捲下來時第一次可能停不準；動畫結束後還沒到底就再補一次
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 450_000_000)
            if !atBottom { withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo("bottom", anchor: .bottom) } }
        }
    }

    // 點引用框：捲到原訊息並短暫標亮
    private func scrollAndFlash(_ seq: Int?, _ proxy: ScrollViewProxy) {
        guard let seq else { return }
        jumpTo = nil
        withAnimation { proxy.scrollTo("m\(seq)", anchor: .center) }
        withAnimation(.easeIn(duration: 0.2)) { flash = seq }
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 1_600_000_000)
            guard flash == seq else { return }
            withAnimation(.easeOut(duration: 0.4)) { flash = nil }
        }
    }

    // ── 輸入列 ─────────────────────────────────────────────
    private var composer: some View {
        VStack(spacing: 6) {
            if let r = replying { replyBar(r) }
            if !staged.isEmpty && !recorder.recording { stagedStrip }
            composerRow
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(.bar)
        // 輸入區最多放大到第一級輔助字體：再大的話 iPhone SE 上輸入框會佔掉半個畫面，看不到訊息
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }

    // 選好的照片／檔案先放在輸入框上方，按「送出」才連同文字一起傳；點 ✕ 可拿掉。
    private var stagedStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(staged, id: \.self) { f in
                    HStack(spacing: 6) {
                        if f.kind == "image", let img = UIImage(contentsOfFile: f.url.path) {
                            Image(uiImage: img).resizable().scaledToFill().frame(width: 40, height: 40).clipShape(RoundedRectangle(cornerRadius: 6))
                        } else {
                            Image(systemName: f.name.lowercased().hasSuffix(".mov") || f.name.lowercased().hasSuffix(".mp4") ? "film" : "doc").font(.title3).frame(width: 40, height: 40)
                        }
                        VStack(alignment: .leading, spacing: 1) {
                            Text(f.name).font(.caption).lineLimit(1)
                            Text(f.sizeText).font(.caption2).foregroundStyle(.secondary)
                        }
                        .frame(maxWidth: 120, alignment: .leading)
                        Button { unstage(f) } label: {
                            Image(systemName: "xmark.circle.fill").font(.title3).frame(width: 32, height: 32)
                        }
                        .accessibilityLabel("拿掉「\(f.name)」")
                    }
                    .padding(.leading, 6)
                    .background(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.secondary.opacity(0.6), lineWidth: 1))
                }
            }
        }
        .accessibilityLabel("待送出的附件 \(staged.count) 個")
        .overlay(alignment: .topTrailing) {
            if staged.count > 1 {
                Text("\(staged.count) 個附件").font(.caption2.bold()).padding(.horizontal, 6).padding(.vertical, 2)
                    .background(Capsule().fill(.bar)).offset(y: -14)
            }
        }
    }

    // 右滑選好的引用：一行摘要加關閉按鈕。
    private func replyBar(_ r: ReplyRef) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "arrowshape.turn.up.left.fill").font(.body).foregroundStyle(.secondary)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text("回覆 \(r.who)").font(.caption.bold()).lineLimit(1)
                Text(r.short).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
            .padding(.leading, 8)
            // 左邊的直線只跟文字一樣高（原本沒給高度，會把整個預覽區撐到半個畫面）
            .overlay(alignment: .leading) { RoundedRectangle(cornerRadius: 2).fill(Color.accentColor).frame(width: 3) }
            Spacer(minLength: 4)
            Button { withAnimation { replying = nil } } label: {
                Image(systemName: "xmark.circle.fill").font(.title3).foregroundStyle(.secondary).frame(width: 32, height: 32)
            }
            .accessibilityLabel("取消回覆")
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(minHeight: 36)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("正在回覆 \(r.who)：\(r.short)")
    }

    private func startReply(_ m: Message) {
        withAnimation(.easeOut(duration: 0.15)) { replying = ReplyRef(m) }
        typingFocus = true
    }

    private func jump(to seq: Int) {
        if c.messages.contains(where: { $0.seq == seq }) { jumpTo = seq } else { note = "原本那則訊息已經不在這支手機上了。" }
    }

    private var canSend: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !staged.isEmpty }

    private func sendDraft() {
        let files = staged
        staged = []
        sendTyped(files: files)
    }

    private func unstage(_ f: LocalFile) {
        staged.removeAll { $0 == f }
        try? FileManager.default.removeItem(at: f.url)
    }

    private var composerRow: some View {
        HStack(alignment: .bottom, spacing: 8) {
            if recorder.recording {
                Button(role: .cancel) { recorder.cancel() } label: {
                    Label("取消", systemImage: "xmark.circle").font(.body.weight(.medium)).frame(minHeight: ComposerSize.button)
                }
                HStack(spacing: 8) {
                    Image(systemName: "record.circle").font(.title2)
                    Text("錄音中 \(Int(recorder.seconds)) 秒").font(.body.monospacedDigit())
                }
                .frame(maxWidth: .infinity, minHeight: ComposerSize.button)
                Button { if let f = recorder.finish() { c.send(text: "", files: [f], replyTo: replying); replying = nil } } label: {
                    Label("送出語音", systemImage: "arrow.up.circle.fill").font(.body.weight(.semibold)).frame(minHeight: ComposerSize.button)
                }
            } else {
                Menu {
                    Button { showPhotos = true } label: { Label("照片或影片", systemImage: "photo.on.rectangle") }
                    Button { showFiles = true } label: { Label("檔案", systemImage: "folder") }
                } label: { ComposerIcon(name: "plus.circle", label: "附加") }
                TextField("跟小桌說…", text: $text, axis: .vertical)
                    .font(.body)
                    .lineLimit(1...6)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 11)
                    .frame(minHeight: ComposerSize.button)
                    .background(RoundedRectangle(cornerRadius: 22).fill(Color(.secondarySystemBackground)))
                    .overlay(RoundedRectangle(cornerRadius: 22).strokeBorder(Color.secondary.opacity(0.4), lineWidth: 1))
                    .focused($typingFocus)
                    .accessibilityIdentifier("chatInput")
                if !canSend {
                    Button {
                        Task { if let e = await recorder.start() { note = e } }
                    } label: { ComposerIcon(name: "mic.circle", label: "錄語音") }
                } else {
                    Button { sendDraft() } label: { ComposerIcon(name: "arrow.up.circle.fill", label: "送出") }
                }
            }
        }
    }

    // ── 草稿 ───────────────────────────────────────────────
    private func loadDraft() {
        guard !draftLoaded else { return }
        draftLoaded = true
        let s = draft.state
        var t = s.text
        if let cid = s.cid {
            if c.messages.contains(where: { $0.cid == cid }) {
                draft.clearSent()
            } else if c.pending.contains(where: { $0.id == cid }) {
                watching = true                     // 還在送，結果出來再處理
            } else if !s.sent.isEmpty {
                // App 在送到之前被關掉了：把那段放回輸入框，之後同步發現其實送到了再拿掉
                restoredBase = s.text
                t = s.text.isEmpty ? s.sent : s.sent + "\n" + s.text
                restored = t
                draft.restoreSent(into: t)      // 文字回到輸入框；cid 留著，之後同步發現已送到才拿掉
            }
        }
        text = t
    }

    private func checkSent() {
        guard let cid = draft.state.cid else { return }
        if c.messages.contains(where: { $0.cid == cid }) {
            if let r = restored, text == r { text = restoredBase }
            restored = nil
            watching = false
            draft.clearSent()
        } else if watching, !c.pending.contains(where: { $0.id == cid }) {
            watching = false                        // 沒送出的那則被按了「刪掉」
            draft.clearSent()
        }
    }

    private func sendTyped(files: [LocalFile] = []) {
        let before = c.pending.last?.id
        c.send(text: text, files: files, replyTo: replying)
        replying = nil
        text = ""
        restored = nil
        if let p = c.pending.last, p.id != before, !p.text.isEmpty {
            draft.sending(p.text, cid: p.id)
            watching = true
        } else {
            draft.typed("")
            draft.flush()
        }
    }

    private func open(_ f: FileRef) {
        Task {
            do { preview = try await c.fetch(f) } catch { note = "打不開「\(f.name)」：\((error as? ApiError)?.message ?? error.localizedDescription)" }
        }
    }

    private func outbox() -> URL {
        let d = FileManager.default.temporaryDirectory.appendingPathComponent("Outbox/\(UUID().uuidString)", isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }

    private func stageFiles(_ urls: [URL]) {
        var list: [LocalFile] = []
        for u in urls {
            let ok = u.startAccessingSecurityScopedResource()
            defer { if ok { u.stopAccessingSecurityScopedResource() } }
            let dest = outbox().appendingPathComponent(u.lastPathComponent)
            do { try FileManager.default.copyItem(at: u, to: dest); list.append(LocalFile(url: dest, name: u.lastPathComponent, kind: "file")) }
            catch { note = "讀不到「\(u.lastPathComponent)」：\(error.localizedDescription)" }
        }
        staged.append(contentsOf: list)
    }

    private func stagePhotos(_ items: [PhotosPickerItem]) async {
        var list: [LocalFile] = []
        for (i, item) in items.enumerated() {
            if item.supportedContentTypes.contains(where: { $0.conforms(to: .movie) }) {
                if let m = try? await item.loadTransferable(type: Movie.self) { list.append(LocalFile(url: m.url, name: m.url.lastPathComponent, kind: "file")) }
                continue
            }
            guard let d = try? await item.loadTransferable(type: Data.self) else { continue }
            let jpeg = UIImage(data: d)?.jpegData(compressionQuality: 0.85) ?? d
            let name = "photo-\(Int(Date().timeIntervalSince1970))-\(i + 1).jpg"
            let url = outbox().appendingPathComponent(name)
            if (try? jpeg.write(to: url)) != nil { list.append(LocalFile(url: url, name: name, kind: "image")) }
        }
        staged.append(contentsOf: list)
    }
}

// 輸入列的尺寸：按鈕和輸入框至少 44 點高（Apple 建議的最小點按範圍）。
enum ComposerSize { static let button: CGFloat = 44 }

struct ComposerIcon: View {
    let name: String
    let label: String
    var body: some View {
        Image(systemName: name)
            .font(.system(size: 30))
            .frame(width: ComposerSize.button, height: ComposerSize.button)
            .contentShape(Rectangle())
            .accessibilityLabel(label)
    }
}

struct Movie: Transferable {
    let url: URL
    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(contentType: .movie) { m in SentTransferredFile(m.url) } importing: { r in
            let d = FileManager.default.temporaryDirectory.appendingPathComponent("Outbox/\(UUID().uuidString)", isDirectory: true)
            try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
            let dest = d.appendingPathComponent(r.file.lastPathComponent)
            try FileManager.default.copyItem(at: r.file, to: dest)
            return Movie(url: dest)
        }
    }
}

// ── 一則訊息 ───────────────────────────────────────────────
struct MessageRow: View {
    let m: Message
    let c: ComputerModel
    let open: (FileRef) -> Void
    var flashing = false
    var reply: () -> Void = {}
    var jump: (Int) -> Void = { _ in }
    @State private var selecting = false
    @State private var dx: CGFloat = 0          // 右滑的距離
    @State private var armed = false            // 拉過門檻了（放開就回覆）

    private static let trigger: CGFloat = 60
    private static let maxPull: CGFloat = 90

    var body: some View {
        bubble
            .offset(x: dx)
            .background(alignment: .leading) {
                // 往右拉時從左邊露出的回覆箭頭；過門檻變實心、放大
                Image(systemName: armed ? "arrowshape.turn.up.left.circle.fill" : "arrowshape.turn.up.left.circle")
                    .font(.title2)
                    .foregroundStyle(.secondary)
                    .scaleEffect(armed ? 1.15 : 0.8)
                    .opacity(Double(min(1, dx / Self.trigger)))
                    .padding(.leading, 14)
                    .accessibilityHidden(true)
            }
            .replySwipe(changed: { x, y in pull(x, y) }, ended: { release() })
            .accessibilityAction(named: "回覆") { reply() }
    }

    // 往右滑回覆（像 LINE、WhatsApp、Telegram）：只認明顯的水平右滑（水平位移超過垂直的兩倍），
    // 上下滑一律交給聊天清單捲動。
    private func pull(_ x: CGFloat, _ y: CGFloat) {
        guard dx > 0 || (x > 0 && x > abs(y) * 2) else { return }
        let px = max(0, x)
        let pulled = px < Self.trigger ? px : Self.trigger + (px - Self.trigger) * 0.35   // 過了門檻就變黏
        dx = min(Self.maxPull, pulled)
        let now = dx >= Self.trigger
        if now != armed {
            armed = now
            if now { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
        }
    }

    private func release() {
        if armed { reply() }
        armed = false
        if dx != 0 { withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) { dx = 0 } }
    }

    private var bubble: some View {
        HStack {
            if m.mine { Spacer(minLength: 48) }
            VStack(alignment: m.mine ? .trailing : .leading, spacing: 6) {
                if m.call == true { Label(m.mine ? "通話中說的" : "通話中回的", systemImage: "phone").font(.caption2).foregroundStyle(.secondary) }
                if let r = m.replyTo { QuoteBox(r: r, mine: m.mine) { if let s = r.seq { jump(s) } } }
                ForEach(m.files ?? []) { f in FileChip(f: f, c: c, mine: m.mine).onTapGesture { open(f) } }
                if let t = m.text, !t.isEmpty {
                    Text(t)
                        .textSelection(.enabled)
                        .padding(.horizontal, 12).padding(.vertical, 8)
                        .foregroundStyle(m.mine ? Color.white : Color.primary)
                        .background(RoundedRectangle(cornerRadius: 16).fill(m.mine ? Color.accentColor : Color(.secondarySystemBackground)))
                        .overlay {
                            // 點引用框跳過來時短暫標亮：底色加粗外框（不只靠顏色）
                            if flashing { RoundedRectangle(cornerRadius: 16).strokeBorder(Color.primary, lineWidth: 3) }
                        }
                        .contextMenu {
                            Button { reply() } label: { Label("回覆", systemImage: "arrowshape.turn.up.left") }
                            Button { UIPasteboard.general.string = t } label: { Label("拷貝整則", systemImage: "doc.on.doc") }
                            Button { selecting = true } label: { Label("選取部分文字", systemImage: "selection.pin.in.out") }
                        }
                        .sheet(isPresented: $selecting) { SelectTextSheet(text: t) }
                }
                Text(m.date, format: .dateTime.month().day().hour().minute()).font(.caption2).foregroundStyle(.secondary)
            }
            if !m.mine { Spacer(minLength: 48) }
        }
        .padding(.horizontal)
        .padding(.vertical, flashing ? 4 : 0)
        .background(flashing ? Color.yellow.opacity(0.25) : Color.clear)
        .contentShape(Rectangle())
    }
}

// 訊息上方的引用小框：誰說的 + 原文前幾個字；點一下捲到原訊息。
struct QuoteBox: View {
    let r: ReplyRef
    let mine: Bool
    let tap: () -> Void
    var body: some View {
        Button(action: tap) {
            HStack(spacing: 6) {
                RoundedRectangle(cornerRadius: 2).fill(Color.secondary).frame(width: 3)
                VStack(alignment: .leading, spacing: 1) {
                    Label(r.who, systemImage: "arrowshape.turn.up.left").font(.caption2.bold())
                    Text(r.short).font(.caption).lineLimit(2).multilineTextAlignment(.leading)
                }
                .foregroundStyle(.secondary)
            }
            .padding(.horizontal, 8).padding(.vertical, 5)
            .frame(maxWidth: 240, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 10).fill(Color(.tertiarySystemBackground)))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.secondary.opacity(0.4), lineWidth: 1))
        }
        .buttonStyle(.plain)
        .disabled(r.seq == nil)
        .accessibilityLabel("回覆 \(r.who)：\(r.short)，點兩下跳到原訊息")
    }
}

struct FileChip: View {
    let f: FileRef
    let c: ComputerModel
    let mine: Bool

    var body: some View {
        if f.isImage, c.isCached(f), let img = UIImage(contentsOfFile: Api.cached(f).path) {
            Image(uiImage: img).resizable().scaledToFit().frame(maxWidth: 240, maxHeight: 300).clipShape(RoundedRectangle(cornerRadius: 12))
                .contextMenu { ShareLink(item: Api.cached(f)) { Label("分享／儲存", systemImage: "square.and.arrow.up") } }
        } else {
            HStack(spacing: 10) {
                Image(systemName: f.symbol).font(.title2).frame(width: 30)
                VStack(alignment: .leading, spacing: 2) {
                    Text(f.isVoice ? "語音訊息" : f.name).font(.subheadline.bold()).lineLimit(2)
                    HStack(spacing: 4) {
                        Text(f.sizeText)
                        if c.loading.contains(f.id) { ProgressView().controlSize(.mini); Text("下載中") }
                        else if c.isCached(f) { Image(systemName: "checkmark"); Text("已下載") }
                        else { Image(systemName: "arrow.down.circle"); Text("點一下打開") }
                    }
                    .font(.caption).foregroundStyle(.secondary)
                }
            }
            .padding(10)
            .frame(maxWidth: 260, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 12).strokeBorder(Color.secondary.opacity(0.6), lineWidth: 1))
            .contextMenu { if c.isCached(f) { ShareLink(item: Api.cached(f)) { Label("分享／儲存", systemImage: "square.and.arrow.up") } } }
        }
    }
}

struct PendingRow: View {
    let p: Pending
    let c: ComputerModel
    var body: some View {
        HStack {
            Spacer(minLength: 48)
            VStack(alignment: .trailing, spacing: 6) {
                if let r = p.replyTo { QuoteBox(r: r, mine: true) {} }
                ForEach(p.files, id: \.self) { f in
                    Label(f.kind == "voice" ? "語音訊息" : f.name, systemImage: f.kind == "image" ? "photo" : f.kind == "voice" ? "waveform" : "doc")
                        .font(.subheadline).padding(8).background(RoundedRectangle(cornerRadius: 12).strokeBorder(.secondary))
                }
                if !p.text.isEmpty {
                    Text(p.text).padding(.horizontal, 12).padding(.vertical, 8)
                        .background(RoundedRectangle(cornerRadius: 16).strokeBorder(Color.accentColor, style: StrokeStyle(lineWidth: 1.5, dash: [5, 3])))
                }
                switch p.state {
                case .sending:
                    HStack(spacing: 4) {
                        ProgressView().controlSize(.mini)
                        Text(p.files.isEmpty ? "傳送中" : "上傳中 \(Int(p.progress * 100))%")
                    }.font(.caption2).foregroundStyle(.secondary)
                case .waiting:
                    HStack(spacing: 4) {
                        Image(systemName: "wifi.exclamationmark")
                        Text("\(waitingNetText)，連上就自動送出")
                    }.font(.caption2).foregroundStyle(.secondary)
                case .failed(let why):
                    VStack(alignment: .trailing, spacing: 4) {
                        Label("沒送出：\(why)", systemImage: "exclamationmark.triangle").font(.caption)
                        HStack {
                            Button("重送") { c.retrySend(p.id) }.buttonStyle(.bordered)
                            Button("刪掉", role: .destructive) { c.discard(p.id) }.buttonStyle(.bordered)
                        }.controlSize(.small)
                    }
                }
            }
        }
        .padding(.horizontal)
    }
}

// ── 語音訊息：點麥克風開始錄，再點「送出語音」 ─────────────────
@MainActor @Observable final class VoiceRecorder {
    var recording = false
    var seconds: Double = 0
    private var rec: AVAudioRecorder?
    private var timer: Timer?
    private var url: URL?

    func start() async -> String? {
        guard await AVAudioApplication.requestRecordPermission() else { return "沒有麥克風權限：請到「設定 → 小桌」打開麥克風。" }
        do {
            let s = AVAudioSession.sharedInstance()
            try s.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker])
            try s.setActive(true)
            let d = FileManager.default.temporaryDirectory.appendingPathComponent("Outbox/\(UUID().uuidString)", isDirectory: true)
            try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
            let u = d.appendingPathComponent("voice.m4a")
            let r = try AVAudioRecorder(url: u, settings: [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 16000, AVNumberOfChannelsKey: 1, AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue])
            r.record(forDuration: 295)
            rec = r
            url = u
            recording = true
            seconds = 0
            timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in Task { @MainActor in self?.seconds = self?.rec?.currentTime ?? 0 } }
            return nil
        } catch { return "錄不了音：\(error.localizedDescription)" }
    }
    func finish() -> LocalFile? {
        let long = (rec?.currentTime ?? 0) >= 0.6
        stop()
        guard long, let url else { return nil }
        return LocalFile(url: url, name: "voice.m4a", kind: "voice")
    }
    func cancel() { stop(); if let url { try? FileManager.default.removeItem(at: url) } }
    private func stop() {
        rec?.stop()
        rec = nil
        timer?.invalidate()
        recording = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

// ── 聊天清單的捲動 ─────────────────────────────────────────
extension View {
    // 打開時停在最底下。iOS 18 起只管「一開始」的位置：內容變高時不再硬拉回底部，
    // 往上看舊訊息時才不會被跳回去（要不要跟著新訊息捲，由 atBottom 決定）。
    @ViewBuilder
    func chatBottomAnchor() -> some View {
        if #available(iOS 18.0, *) {
            defaultScrollAnchor(.bottom, for: .initialOffset)
        } else {
            defaultScrollAnchor(.bottom)
        }
    }

    // 回報目前是不是停在最底下（離底部 120 點以內都算）。iOS 17 改用最底下那條線出現／消失來判斷。
    @ViewBuilder
    func trackAtBottom(_ atBottom: Binding<Bool>) -> some View {
        if #available(iOS 18.0, *) {
            onScrollGeometryChange(for: Bool.self) { g in
                g.contentOffset.y + g.containerSize.height >= g.contentSize.height - 120
            } action: { _, now in
                if atBottom.wrappedValue != now { atBottom.wrappedValue = now }
            }
        } else {
            self
        }
    }

    // 回報是不是往上捲超過大約一個畫面高（iOS 18 起）。出現和消失的門檻分開（一個畫面高／半個畫面高），
    // 在門檻附近慢慢捲時按鈕不會一直閃。iOS 17 沒有捲動位置可讀，不做事（改用 atBottom 判斷）。
    @ViewBuilder
    func trackFarFromBottom(_ far: Binding<Bool>) -> some View {
        if #available(iOS 18.0, *) {
            onScrollGeometryChange(for: BottomGap.self) { g in
                BottomGap(gap: g.contentSize.height - (g.contentOffset.y + g.containerSize.height),
                          screen: g.containerSize.height)
            } action: { _, now in
                let was = far.wrappedValue
                let next = was ? now.gap > now.screen * 0.5 : now.gap > now.screen
                if next != was { far.wrappedValue = next }
            }
        } else {
            self
        }
    }

    // 右滑回覆的手勢。
    // iOS 18 起 SwiftUI 的 DragGesture 掛在捲動內容上會跟清單搶手勢（前幾下滑了畫面不動），
    // 所以改用 UIKit 的拖曳手勢：一開始就判斷方向，不是明顯往右的水平拖動就直接放棄，上下滑完全交給清單。
    @ViewBuilder
    func replySwipe(changed: @escaping (CGFloat, CGFloat) -> Void, ended: @escaping () -> Void) -> some View {
        if #available(iOS 18.0, *) {
            gesture(ReplyPanGesture(changed: changed, ended: ended))
        } else {
            simultaneousGesture(
                DragGesture(minimumDistance: 20, coordinateSpace: .local)
                    .onChanged { g in changed(g.translation.width, g.translation.height) }
                    .onEnded { _ in ended() }
            )
        }
    }
}

// 離最底部還有多遠、清單一個畫面有多高
struct BottomGap: Equatable {
    var gap: CGFloat
    var screen: CGFloat
}

@available(iOS 18.0, *)
struct ReplyPanGesture: UIGestureRecognizerRepresentable {
    var changed: (CGFloat, CGFloat) -> Void
    var ended: () -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let g = UIPanGestureRecognizer()
        g.maximumNumberOfTouches = 1
        g.cancelsTouchesInView = false
        g.delegate = context.coordinator
        return g
    }

    func handleUIGestureRecognizerAction(_ g: UIPanGestureRecognizer, context: Context) {
        switch g.state {
        case .began:
            // 確定是右滑回覆了：把這次觸控從清單的捲動手勢拿掉，拖的時候畫面不會上下飄
            if let pan = context.coordinator.scrollPan(of: g) {
                pan.isEnabled = false
                pan.isEnabled = true
            }
            let t = g.translation(in: g.view)
            changed(t.x, t.y)
        case .changed:
            let t = g.translation(in: g.view)
            changed(t.x, t.y)
        case .ended, .cancelled, .failed:
            ended()
        default:
            break
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        // 只有「往右、水平位移超過垂直兩倍」才開始；其他（上下滑、往左、斜滑）一律放棄，交給清單捲動
        func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
            guard let p = g as? UIPanGestureRecognizer else { return false }
            let t = p.translation(in: p.view)
            let v = p.velocity(in: p.view)
            let x = t.x != 0 ? t.x : v.x
            let y = t.x != 0 ? t.y : v.y
            guard x > 0, x > abs(y) * 2 else { return false }
            // 從螢幕最左邊滑進來的是「返回上一頁」，不當成回覆
            let start = p.location(in: nil).x - t.x
            return start > 24
        }

        // 跟清單的捲動同時辨認：上下滑時清單馬上就能動，不用等這個手勢失敗
        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            if isPagePop(other, from: g) { return false }
            return true
        }

        // iOS 26 起導覽列多了「在畫面任何地方右滑都能返回」的手勢，會搶走訊息上的右滑回覆。
        // 讓返回手勢先等這個手勢失敗：在訊息上明顯右滑就是回覆；從螢幕最左邊滑（上面 shouldBegin 會放棄）、
        // 或在訊息以外的地方右滑，返回手勢照常可用。
        func gestureRecognizer(_ g: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            isPagePop(other, from: g)
        }

        // other 是不是這個畫面所在導覽堆疊的返回手勢（邊緣右滑或整頁右滑）
        func isPagePop(_ other: UIGestureRecognizer, from g: UIGestureRecognizer) -> Bool {
            guard let nav = navigationController(of: g) else { return false }
            if other === nav.interactivePopGestureRecognizer { return true }
            if let content = contentPop(of: nav), other === content { return true }
            // 保險：導覽控制器本身畫面上的其他拖曳手勢也一律視為返回手勢
            return other.view === nav.view && other is UIPanGestureRecognizer
        }

        // iOS 26 的整頁返回手勢；用 selector 取，舊版 SDK 也能編譯，舊系統上沒有就回 nil
        func contentPop(of nav: UINavigationController) -> UIGestureRecognizer? {
            let sel = NSSelectorFromString("interactiveContentPopGestureRecognizer")
            guard nav.responds(to: sel) else { return nil }
            return nav.perform(sel)?.takeUnretainedValue() as? UIGestureRecognizer
        }

        func navigationController(of g: UIGestureRecognizer) -> UINavigationController? {
            var r: UIResponder? = g.view
            while let x = r {
                if let nav = x as? UINavigationController { return nav }
                r = x.next
            }
            return nil
        }

        func scrollPan(of g: UIGestureRecognizer) -> UIPanGestureRecognizer? {
            var v = g.view
            while let x = v {
                if let s = x as? UIScrollView { return s.panGestureRecognizer }
                v = x.superview
            }
            return nil
        }
    }
}
