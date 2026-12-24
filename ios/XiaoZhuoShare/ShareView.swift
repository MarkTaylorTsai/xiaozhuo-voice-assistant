import SwiftUI

struct ShareView: View {
    @Bindable var m: ShareModel
    @FocusState private var typing: Bool

    var body: some View {
        NavigationStack {
            Group {
                switch m.phase {
                case .loading(let i, let n):
                    VStack(spacing: 14) { ProgressView(); Text(n > 1 ? "正在讀取第 \(i)／\(n) 個…" : "正在讀取…") }
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                case .unpaired: unpaired
                default: content
                }
            }
            .navigationTitle("傳給小桌")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if m.phase != .sent { Button(closeLabel) { m.finish() }.accessibilityIdentifier("shareClose") }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if m.phase == .editing {
                        Button { typing = false; m.send() } label: { Text("傳送").bold().padding(.horizontal, 6) }
                            .disabled(!m.canSend).accessibilityIdentifier("shareSend")
                    }
                }
            }
            .alert(m.alert ?? "", isPresented: Binding(get: { m.alert != nil }, set: { if !$0 { m.alert = nil } })) { Button("好") {} }
        }
    }

    private var closeLabel: String {
        switch m.phase {
        case .sending: return "先關掉"
        case .waiting, .failed, .unpaired: return "關閉"
        default: return "取消"
        }
    }

    private var unpaired: some View {
        VStack(spacing: 16) {
            Image(systemName: "link.badge.plus").font(.system(size: 48)).foregroundStyle(.secondary)
            Text("還沒有配對的電腦").font(.title3.bold())
            Text("請先打開小桌 App 配對電腦，再回來分享。\n如果本來就配對過、只是剛更新 App，打開一次小桌就可以了。\n這次的內容沒有送出。")
                .multilineTextAlignment(.center).foregroundStyle(.secondary)
        }
        .padding(28)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var editing: Bool { m.phase == .editing }

    private var content: some View {
        List {
            if !editing { Section { status } }
            else if m.tooMany { Label("一次最多 \(ShareFormat.maxItems) 個，請先按 ✕ 拿掉 \(m.rows.count - ShareFormat.maxItems) 個", systemImage: "exclamationmark.triangle") }
            else if m.hasProblem { Label("有不能傳的項目，請先按 ✕ 拿掉", systemImage: "exclamationmark.triangle") }
            Section {
                TextField("要小桌做什麼？（可以不寫）", text: $m.note, axis: .vertical)
                    .lineLimit(2...6).focused($typing).disabled(!editing)
                    .accessibilityIdentifier("shareNote")
                    .onChange(of: m.note) { _, t in if t.count > ShareFormat.maxNote { m.note = String(t.prefix(ShareFormat.maxNote)) } }
                if m.computers.count > 1 {
                    Picker("傳到", selection: $m.target) { ForEach(m.computers) { Text($0.name).tag($0.id) } }.disabled(!editing)
                } else {
                    LabeledContent("傳到", value: m.targetName)
                }
            }
            if !m.rows.isEmpty {
                Section {
                    ForEach(m.rows) { r in row(r) }
                } header: { Text("\(m.rows.count) 個附件，會合成同一則訊息") }
            }
            if !m.urls.isEmpty || !m.texts.isEmpty {
                Section("分享的文字") {
                    ForEach(m.urls, id: \.self) { Label($0, systemImage: "link").font(.subheadline).lineLimit(3) }
                    ForEach(m.texts, id: \.self) { Label($0, systemImage: "text.alignleft").font(.subheadline).lineLimit(6) }
                }
            }
        }
    }

    private func row(_ r: ShareModel.Row) -> some View {
        HStack(spacing: 10) {
            Group {
                if let t = r.thumb { Image(uiImage: t).resizable().scaledToFill().frame(width: 44, height: 44).clipShape(RoundedRectangle(cornerRadius: 6)) }
                else { Image(systemName: symbol(r)).font(.title2) }
            }
            .frame(width: 44, height: 44)
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(r.name).font(.subheadline).lineLimit(2)
                if let p = r.problem { Label(p, systemImage: "exclamationmark.triangle").font(.caption) }
                else {
                    Text([ByteCountFormatter.string(fromByteCount: Int64(r.size), countStyle: .file), r.note].compactMap { $0 }.joined(separator: "・"))
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 4)
            if editing {
                Button { m.drop(r) } label: { Image(systemName: "xmark.circle").font(.title3).frame(width: 40, height: 40).contentShape(Rectangle()) }
                    .buttonStyle(.plain).accessibilityLabel("拿掉「\(r.name)」")
            }
        }
    }
    private func symbol(_ r: ShareModel.Row) -> String {
        switch (r.name as NSString).pathExtension.lowercased() {
        case "zip", "7z", "rar", "gz", "tar": return "doc.zipper"
        case "mov", "mp4", "m4v": return "film"
        case "mp3", "m4a", "wav", "aac": return "music.note"
        case "pdf": return "doc.richtext"
        case "xlsx", "xls", "csv": return "tablecells"
        case "txt", "md", "doc", "docx": return "doc.text"
        default: return r.problem == nil ? "doc" : "questionmark.folder"
        }
    }

    // 狀態：每一種的圖示形狀都不同，而且一定有文字
    @ViewBuilder private var status: some View {
        switch m.phase {
        case .sending:
            VStack(alignment: .leading, spacing: 8) {
                Label("傳送中 \(Int(m.progress * 100))%", systemImage: "arrow.up.circle").font(.headline)
                ProgressView(value: m.progress)
                Text("先關掉也不會弄丟，之後打開小桌 App 會接著送。").font(.caption).foregroundStyle(.secondary)
            }
        case .sent:
            Label("已送到 \(m.targetName) 的小桌", systemImage: "checkmark.circle.fill").font(.headline).accessibilityIdentifier("shareSent")
        case .waiting(let why): problem("還沒送出，已經留在手機裡", why + "。可以按重試，或先關掉，之後打開小桌 App 會自動接著送，不會重複。", "wifi.exclamationmark")
        case .failed(let why): problem("沒有送出", why, "exclamationmark.triangle")
        default: EmptyView()
        }
    }
    private func problem(_ title: String, _ text: String, _ symbol: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(title, systemImage: symbol).font(.headline).accessibilityIdentifier("shareProblem")
            Text(text).font(.subheadline)
            if m.canRetry { Button { m.retry() } label: { Label("重試", systemImage: "arrow.clockwise") }.buttonStyle(.bordered).accessibilityIdentifier("shareRetry") }
        }
    }
}
