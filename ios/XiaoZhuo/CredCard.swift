import SwiftUI

// 對話裡的帳密表單卡片。
//   小桌呼叫 request_credential 時，對話最下面出現一張：服務、為什麼要登入、要填的欄位、第三方登入、「送出」、「這次不要」。
//   處理完（存好、改用第三方、這次不要、逾時、在別台填好）變成一張只有狀態的小卡片，照處理的時間排在訊息之間，沒有任何值。
// 卡片不是聊天訊息：表單和狀態都來自 GET /phone/creds（CredsView.swift），不進聊天紀錄的存檔。
// 填到一半的值只在 CredDrafts（記憶體）：送出、離開對話、表單在別處處理掉就清空；不進草稿、不寫檔、App 不會放進剪貼簿。
// 切到別的 App（畫面不在前景）時把卡片內容蓋住，系統存的切換畫面縮圖就不會拍到。

// 從推播、待辦事項點過來，要捲到哪一張。
struct CredFocus: Hashable { let computer: String; let id: String }

// 填到一半的值，只在記憶體。
@MainActor @Observable final class CredDrafts {
    private var values: [String: [String: String]] = [:]
    func get(_ id: String, _ key: String) -> String { values[id]?[key] ?? "" }
    func set(_ id: String, _ key: String, _ v: String) { values[id, default: [:]][key] = v }
    func filled(_ id: String) -> [String: String] { (values[id] ?? [:]).filter { !$0.value.isEmpty } }
    func wipe(_ id: String) { values[id] = nil }
    func wipeAll() { values = [:] }
    func keep(only ids: Set<String>) { for k in values.keys where !ids.contains(k) { values[k] = nil } }
}

// 對話清單的一列：訊息，或處理完的帳密表單。
enum ChatEntry: Identifiable {
    case message(Message)
    case cred(CredDone)
    var id: String {
        switch self {
        case .message(let m): return "m\(m.seq)"
        case .cred(let d): return "cred-" + d.id
        }
    }
    // 照時間把狀態卡片插進訊息之間（訊息維持電腦給的順序）。比手機上最舊的訊息還早的不顯示。
    static func merge(_ messages: [Message], _ done: [CredDone]) -> [ChatEntry] {
        guard !done.isEmpty else { return messages.map { .message($0) } }
        let first = messages.first?.at ?? 0
        var rest = done.filter { $0.at >= first }.sorted { $0.at < $1.at }[...]
        var out: [ChatEntry] = []
        out.reserveCapacity(messages.count + rest.count)
        for m in messages {
            while let d = rest.first, d.at < m.at { out.append(.cred(d)); rest = rest.dropFirst() }
            out.append(.message(m))
        }
        out += rest.map { .cred($0) }
        return out
    }
}

// ── 還沒填的卡片 ─────────────────────────────────────────────
struct CredCard: View {
    let c: ComputerModel
    let req: CredRequest
    let drafts: CredDrafts
    var flashing = false
    var onFocus: (String?) -> Void = { _ in }       // 正在填哪一欄（nil = 沒有在填）
    @State private var extras = Extras.shared
    @State private var shown: Set<String> = []       // 按了眼睛、正在顯示的欄位
    @State private var busy: String?
    @State private var error: String?
    @State private var focus: String?
    @Environment(\.scenePhase) private var phase

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label { Text(req.service).font(.headline) } icon: { Image(systemName: req.update == true ? "arrow.triangle.2.circlepath" : "key.fill") }
                .accessibilityAddTraits(.isHeader)
            CredPill(text: req.update == true ? "等你重新填帳密" : "等你填帳密", symbol: "hourglass", dashed: true)
            if let why = req.reason, !why.isEmpty { Text(why).font(.subheadline) }
            VStack(alignment: .leading, spacing: 10) {
                ForEach(req.fields, id: \.key) { f in field(f) }
            }
            .opacity(phase == .active ? 1 : 0)
            .overlay {
                if phase != .active { Label("內容先遮住", systemImage: "eye.slash").font(.subheadline).foregroundStyle(.secondary) }
            }
            if let error { Label(error, systemImage: "exclamationmark.triangle").font(.subheadline.bold()).accessibilityIdentifier("credError") }
            if let busy {
                HStack(spacing: 8) { ProgressView(); Text(busy) }.font(.subheadline)
            } else {
                ButtonRow {
                    Button { send() } label: { Label("送出", systemImage: "lock.fill") }
                        .buttonStyle(.borderedProminent)
                        .disabled(drafts.filled(req.id).isEmpty)
                        .accessibilityIdentifier("credSend")
                    ForEach(req.thirdParty, id: \.key) { p in
                        Button { answer { try await c.api.credThirdParty(req, provider: p.key) } } label: { Label("用 \(p.label) 登入", systemImage: "person.badge.key") }
                    }
                    Button { answer { try await c.api.credDecline(req) } } label: { Label("這次不要", systemImage: "xmark.circle") }
                        .accessibilityIdentifier("credDecline")
                }
                .buttonStyle(.bordered)
                .id("credActions-" + req.id)
            }
            Label("在手機上先加密才送出，只有 \(c.info.name) 解得開；不會變成聊天訊息，小桌看不到內容。名稱：\(req.name)", systemImage: "lock")
                .font(.caption).foregroundStyle(.secondary)
        }
        .padding(14)
        .frame(maxWidth: 520, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 16).fill(Color(.secondarySystemBackground)))
        .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(Color.primary, lineWidth: flashing ? 4 : 1.5))
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("credCard")
        .onChange(of: phase) { _, p in if p != .active { shown = [] } }
        .onChange(of: focus) { _, k in onFocus(k) }
        .onDisappear { shown = []; onFocus(nil) }
    }

    @ViewBuilder private func field(_ f: CredField) -> some View {
        let b = Binding(get: { drafts.get(req.id, f.key) }, set: { drafts.set(req.id, f.key, $0); error = nil })
        VStack(alignment: .leading, spacing: 4) {
            Text(f.label).font(.subheadline.bold()).accessibilityHidden(true)
            HStack(spacing: 8) {
                CredTextField(label: f.label, secret: f.secret, last: f.key == req.fields.last?.key, id: "cred-" + f.key, text: b,
                              focused: Binding(get: { focus == f.key }, set: { on in if on { focus = f.key } else if focus == f.key { focus = nil } }),
                              onReturn: { next(after: f) })
                .disabled(busy != nil)
                .padding(.horizontal, 12)
                .frame(minHeight: 44)
                .background(RoundedRectangle(cornerRadius: 10).fill(Color(.systemBackground)))
                .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.secondary.opacity(0.6), lineWidth: 1))
                if f.secret {
                    Button { if shown.contains(f.key) { shown.remove(f.key) } else { shown.insert(f.key) } } label: {
                        Image(systemName: shown.contains(f.key) ? "eye.slash" : "eye").font(.title3).frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(shown.contains(f.key) ? "隱藏\(f.label)" : "顯示\(f.label)")
                    .accessibilityIdentifier("credEye-" + f.key)
                }
            }
            // 按眼睛時把內容顯示在下面一行；輸入框一直是安全輸入（系統鍵盤不會學、第三方鍵盤看不到）
            if f.secret, shown.contains(f.key) {
                Label { Text(verbatim: b.wrappedValue.isEmpty ? "（還沒填）" : b.wrappedValue).font(.body.monospaced()) } icon: { Image(systemName: "eye") }
                    .accessibilityIdentifier("credShown-" + f.key)
            }
        }
    }

    private func next(after f: CredField) {
        guard let i = req.fields.firstIndex(of: f) else { return }
        if i + 1 < req.fields.count { focus = req.fields[i + 1].key } else { send() }      // 最後一欄按鍵盤的「傳送」就送出
    }

    private func send() {
        let values = drafts.filled(req.id)
        guard !values.isEmpty else { return }
        shown = []
        answer(label: "加密送出中…") { try await c.api.credSaveLatest(req.id, values: values) }
    }

    // 成功就清掉值，畫面由電腦給的狀態換成「已加密存好」；失敗時值還在，可以直接再按一次。
    private func answer(label: String = "送出中…", _ call: @escaping () async throws -> Api.CredResult) {
        guard busy == nil else { return }
        busy = label
        error = nil
        focus = nil
        Task { @MainActor in
            do { _ = try await call(); drafts.wipe(req.id) }
            catch { self.error = "沒送出去：" + ((error as? ApiError)?.status == 404 ? "這張表單已經處理過或過期了" : Extras.message(error)) }
            await extras.refreshCreds(c)
            busy = nil
        }
    }
}

// ── 輸入框 ───────────────────────────────────────────────────
// 自己包 UITextField，因為 SwiftUI 的 SecureField 離開畫面時（切分頁、返回），iOS 會看到「帳號＋密碼欄位消失了」而跳出
// 「要儲存密碼嗎」：會把帳密存到別的地方，還蓋住整個畫面。這裡在離開畫面之前先把欄位清空，系統就沒有東西可以存。
struct CredTextField: UIViewRepresentable {
    let label: String
    let secret: Bool
    let last: Bool
    let id: String
    @Binding var text: String
    @Binding var focused: Bool
    let onReturn: () -> Void
    @Environment(\.isEnabled) private var enabled

    final class Field: UITextField {
        var leaving: () -> Void = {}
        override func willMove(toWindow newWindow: UIWindow?) {
            if newWindow == nil { leaving(); text = "" }
            super.willMove(toWindow: newWindow)
        }
        // 帳密不進剪貼簿、不分享、不查詢；貼上可以
        override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
            action == #selector(paste(_:)) || action == #selector(select(_:)) || action == #selector(selectAll(_:)) || action == #selector(delete(_:))
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIView(context: Context) -> Field {
        let f = Field()
        f.delegate = context.coordinator
        f.addTarget(context.coordinator, action: #selector(Coordinator.changed(_:)), for: .editingChanged)
        f.leaving = { [weak c = context.coordinator] in c?.active = false }
        f.font = .preferredFont(forTextStyle: .body)
        f.adjustsFontForContentSizeCategory = true
        f.placeholder = label
        f.accessibilityIdentifier = id
        f.accessibilityLabel = label
        f.isSecureTextEntry = secret
        f.textContentType = secret ? .oneTimeCode : nil
        f.autocapitalizationType = .none
        f.autocorrectionType = .no
        f.spellCheckingType = .no
        f.smartQuotesType = .no
        f.smartDashesType = .no
        f.smartInsertDeleteType = .no
        f.returnKeyType = last ? .send : .next
        f.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return f
    }
    func updateUIView(_ f: Field, context: Context) {
        context.coordinator.parent = self
        if f.window != nil || f.superview == nil { context.coordinator.active = true }
        if f.text != text, f.markedTextRange == nil { f.text = text }
        f.isEnabled = enabled
        if focused, !f.isFirstResponder, f.window != nil { DispatchQueue.main.async { f.becomeFirstResponder() } }
        if !focused, f.isFirstResponder { DispatchQueue.main.async { f.resignFirstResponder() } }
    }

    @MainActor final class Coordinator: NSObject, UITextFieldDelegate {
        var parent: CredTextField
        var active = true
        init(_ p: CredTextField) { parent = p }
        @objc func changed(_ f: UITextField) { if active { parent.text = f.text ?? "" } }
        func textFieldDidBeginEditing(_ f: UITextField) { if !parent.focused { parent.focused = true } }
        func textFieldDidEndEditing(_ f: UITextField) { if parent.focused { parent.focused = false } }
        func textFieldShouldReturn(_ f: UITextField) -> Bool { parent.onReturn(); return false }
    }
}

// ── 處理完的卡片：只有狀態 ───────────────────────────────────
struct CredDoneCard: View {
    let d: CredDone
    var flashing = false
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label { Text(d.service).font(.subheadline.bold()) } icon: { Image(systemName: "key") }
            CredPill(text: d.statusText, symbol: d.symbol)
            Text(d.date, format: .dateTime.month().day().hour().minute()).font(.caption).foregroundStyle(.secondary)
            if let w = d.whereText { Text(w).font(.caption).foregroundStyle(.secondary) }
        }
        .padding(12)
        .frame(maxWidth: 520, alignment: .leading)
        .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(flashing ? Color.primary : Color.secondary.opacity(0.6), style: StrokeStyle(lineWidth: flashing ? 4 : 1, dash: flashing ? [] : [5, 3])))
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("credDone")
    }
}

// 狀態：圖示形狀＋文字，不靠顏色。
struct CredPill: View {
    let text: String
    let symbol: String
    var dashed = false
    var body: some View {
        Label(text, systemImage: symbol).labelStyle(.titleAndIcon).font(.subheadline.bold())
            .padding(.horizontal, 10).padding(.vertical, 4)
            .overlay(Capsule().strokeBorder(Color.primary, style: StrokeStyle(lineWidth: 1.5, dash: dashed ? [4, 3] : [])))
    }
}
