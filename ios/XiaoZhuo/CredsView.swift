import SwiftUI
import CryptoKit

// 代填帳密（電腦上的 vault.mjs）：
//   小桌要登入、但還沒存過帳密時，會開一張「要你填帳密」的表單：出現在對話最下面（CredCard.swift），同時推播；待辦事項分頁只有一行提示。
//   可以填帳號密碼、選第三方登入（用 Google 登入…）、或「這次不要」。
//   填的值在手機上就用那張表單的一次性公鑰加密（P-256 ECDH + HKDF-SHA256 + AES-GCM），只有那台電腦解得開，
//   中間經過的 Cloudflare 也看不到；電腦再用 Windows DPAPI 加密存起來。App 不會留下值。
//   「帳密保管庫」列出已存的名稱和服務（沒有值），可以更新（重新填）或刪除（會再確認一次）。
// 伺服器：GET /phone/creds、POST /phone/creds/<id>/answer、/phone/creds/update、/phone/creds/delete。舊版電腦回 404。
// 狀態一律「圖示形狀 + 文字」，不靠顏色分辨（色盲友善）。

// ── 資料 ─────────────────────────────────────────────────────
struct CredField: Codable, Hashable { let key: String; let label: String; let secret: Bool }
struct CredProvider: Codable, Hashable { let key: String; let label: String }
struct CredRequest: Codable, Hashable, Identifiable {
    let id: String
    let name: String
    let service: String
    let fields: [CredField]
    let thirdParty: [CredProvider]
    var reason: String?
    var update: Bool?
    let at: Double
    let pub: String
    var date: Date { Date(timeIntervalSince1970: at / 1000) }
}
struct CredSaved: Codable, Hashable, Identifiable {
    let name: String
    let service: String
    let fields: [CredField]
    var thirdParty: String?
    var updated: Double?
    var id: String { name }
    var usesThirdParty: Bool { !(thirdParty ?? "").isEmpty }
    var updatedDate: Date? { updated.map { Date(timeIntervalSince1970: $0 / 1000) } }
}
struct CredList: Codable, Hashable {
    let now: Double
    let requests: [CredRequest]
    let saved: [CredSaved]
    var recent: [CredDone]?           // 最近處理完的
}
// 處理完的表單：只有狀態，沒有值。device 是在哪一台填的（舊版電腦沒有）。
struct CredDone: Codable, Hashable, Identifiable {
    let id: String
    let name: String
    let service: String
    let result: String                // saved、thirdparty、declined、expired
    var provider: String?
    var via: String?
    var device: String?
    let at: Double
    var date: Date { Date(timeIntervalSince1970: at / 1000) }
    var statusText: String {
        switch result {
        case "saved": return "已加密存好"
        case "thirdparty": return "改用 \(credProviderLabel(provider ?? "")) 登入"
        case "declined": return "這次不要"
        case "expired": return "逾時，沒有填"
        default: return "已經處理"
        }
    }
    var symbol: String {
        switch result {
        case "saved": return "checkmark.seal"
        case "thirdparty": return "person.badge.key"
        case "declined": return "xmark.circle"
        case "expired": return "clock.badge.exclamationmark"
        default: return "circle"
        }
    }
    var whereText: String? {
        if let d = device, !d.isEmpty { return "在「\(d)」處理的" }
        return via == "desktop" ? "在電腦的小桌視窗處理的" : nil
    }
}
func credProviderLabel(_ k: String) -> String {
    ["google": "Google", "apple": "Apple", "microsoft": "Microsoft", "line": "LINE", "facebook": "Facebook", "github": "GitHub"][k] ?? k
}

// 手機這一邊的加密：跟電腦 vault.mjs 的 openBox 對應。
enum CredBox {
    struct Failure: LocalizedError { let errorDescription: String? }
    static func seal(pub: String, id: String, values: [String: String]) throws -> (epk: String, box: String) {
        guard let raw = Data(base64Encoded: pub) else { throw Failure(errorDescription: "電腦給的公鑰格式不對") }
        let server = try P256.KeyAgreement.PublicKey(x963Representation: raw)
        let me = P256.KeyAgreement.PrivateKey()
        let shared = try me.sharedSecretFromKeyAgreement(with: server)
        let key = shared.hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data(id.utf8), sharedInfo: Data("xiaozhuo-cred-v1".utf8), outputByteCount: 32)
        let plain = try JSONSerialization.data(withJSONObject: ["values": values])
        let sealed = try AES.GCM.seal(plain, using: key)
        guard let combined = sealed.combined else { throw Failure(errorDescription: "加密失敗") }
        return (me.publicKey.x963Representation.base64EncodedString(), combined.base64EncodedString())
    }
}

extension Api {
    struct CredResult: Decodable { let ok: Bool; var message: String?; var result: String?; var request: CredRequest? }
    private func credPost(_ path: String, _ obj: [String: Any]) async throws -> CredResult {
        try JSONDecoder().decode(CredResult.self, from: try await request("POST", path, body: try JSONSerialization.data(withJSONObject: obj), timeout: 30))
    }
    func creds() async throws -> CredList { try JSONDecoder().decode(CredList.self, from: try await request("GET", "/phone/creds", timeout: 20)) }
    // 填好的值：先加密再送。
    func credSave(_ r: CredRequest, values: [String: String]) async throws -> CredResult {
        let s = try CredBox.seal(pub: r.pub, id: r.id, values: values)
        return try await credPost("/phone/creds/\(Api.enc(r.id))/answer", ["action": "save", "epk": s.epk, "box": s.box])
    }
    // 送出前先拿這張表單現在的公鑰（電腦上的小桌重開過就會換一把）。
    func credSaveLatest(_ id: String, values: [String: String]) async throws -> CredResult {
        guard let r = try await creds().requests.first(where: { $0.id == id }) else { throw ApiError(message: "這張表單已經處理過或過期了", status: 404) }
        return try await credSave(r, values: values)
    }
    func credThirdParty(_ r: CredRequest, provider: String) async throws -> CredResult {
        try await credPost("/phone/creds/\(Api.enc(r.id))/answer", ["action": "thirdparty", "provider": provider])
    }
    func credDecline(_ r: CredRequest) async throws -> CredResult {
        try await credPost("/phone/creds/\(Api.enc(r.id))/answer", ["action": "decline"])
    }
    func credUpdate(_ name: String) async throws -> CredResult { try await credPost("/phone/creds/update", ["name": name]) }
    func credDelete(_ name: String) async throws -> CredResult { try await credPost("/phone/creds/delete", ["name": name]) }
}

// ── 待辦事項分頁：只留一行提示，表單在對話裡（CredCard.swift） ─────
struct CredRequestsSection: View {
    let c: ComputerModel
    let showName: Bool
    @State private var extras = Extras.shared

    var body: some View {
        let list = extras.creds[c.id]?.requests ?? []
        if let first = list.last {                 // 電腦給的順序是新的在前面，對話裡最舊的一張在最上面
            Section {
                Button { extras.showCred(c, first.id) } label: {
                    HStack {
                        Label((showName ? c.info.name + "・" : "") + "要你填帳密・\(list.count) 張，到對話裡填", systemImage: "key")
                        Spacer(minLength: 4)
                        Image(systemName: "chevron.right").font(.footnote.bold()).foregroundStyle(.secondary).accessibilityHidden(true)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("credHint")
            }
        }
    }
}

// ── 帳密保管庫：已存的名稱和服務（沒有值），更新或刪除 ───────
struct CredVaultLink: View {
    let computers: [ComputerModel]
    @State private var extras = Extras.shared
    var body: some View {
        let n = computers.reduce(0) { $0 + (extras.creds[$1.id]?.saved.count ?? 0) }
        if computers.contains(where: { extras.creds[$0.id] != nil }) {
            Section {
                NavigationLink { CredVaultView(computers: computers) } label: {
                    Label("帳密保管庫（\(n) 筆）", systemImage: "lock.rectangle.stack")
                }
            }
        }
    }
}

struct CredVaultView: View {
    let computers: [ComputerModel]
    @State private var extras = Extras.shared
    @State private var deleting: (ComputerModel, CredSaved)?
    @State private var result: String?

    var body: some View {
        List {
            ForEach(computers) { c in
                if let l = extras.creds[c.id] {
                    Section {
                        if l.saved.isEmpty { NoteRow(text: "還沒有存任何帳密", symbol: "lock.open") }
                        ForEach(l.saved) { x in row(c, x) }
                    } header: {
                        Text(computers.count > 1 ? c.info.name : "已存的帳密")
                    } footer: {
                        Text("只列名稱和服務。值用 Windows DPAPI 加密存在電腦上，手機看不到。左滑或長按可以更新、刪除。")
                    }
                }
                if let e = extras.errors["creds|" + c.id] { NoteRow(text: "\(c.info.name)：\(e)") }
            }
        }
        .navigationTitle("帳密保管庫")
        .refreshable { for c in computers { await extras.refreshCreds(c) } }
        .alert("確定要刪除嗎？", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), presenting: deleting) { d in
            Button("先不要", role: .cancel) {}
            Button("刪除", role: .destructive) { Task { await delete(d.0, d.1) } }
        } message: { d in Text("刪掉 \(d.1.name)（\(d.1.service)）。之後小桌要登入這個服務會再問你一次。") }
        .alert("帳密保管庫", isPresented: Binding(get: { result != nil }, set: { if !$0 { result = nil } })) {
            Button("好") {}
        } message: { Text(result ?? "") }
    }

    private func row(_ c: ComputerModel, _ x: CredSaved) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Label { Text(x.service).font(.headline) } icon: { Image(systemName: x.usesThirdParty ? "person.badge.key" : "key") }
            Text(x.name).font(.caption).foregroundStyle(.secondary)
            Text(x.usesThirdParty ? "用 \(credProviderLabel(x.thirdParty ?? "")) 登入" : x.fields.map(\.label).joined(separator: "、"))
                .font(.caption).foregroundStyle(.secondary)
            if let d = x.updatedDate { Text("\(Text(d, style: .relative))前更新").font(.caption2).foregroundStyle(.secondary) }
        }
        .swipeActions(edge: .trailing) {
            Button(role: .destructive) { deleting = (c, x) } label: { Label("刪除", systemImage: "trash") }
            Button { Task { await update(c, x) } } label: { Label("更新", systemImage: "arrow.triangle.2.circlepath") }
        }
        .contextMenu {
            Button { Task { await update(c, x) } } label: { Label("更新（重新填）", systemImage: "arrow.triangle.2.circlepath") }
            Button(role: .destructive) { deleting = (c, x) } label: { Label("刪除", systemImage: "trash") }
        }
    }

    private func update(_ c: ComputerModel, _ x: CredSaved) async {
        do {
            let r = try await c.api.credUpdate(x.name)
            await extras.refreshCreds(c)
            if let req = r.request { extras.showCred(c, req.id) }       // 到對話裡的卡片重新填
        } catch { result = "沒辦法更新：" + Extras.message(error) }
    }
    private func delete(_ c: ComputerModel, _ x: CredSaved) async {
        do { result = try await c.api.credDelete(x.name).message ?? "刪掉了" } catch { result = "沒刪成功：" + Extras.message(error) }
        await extras.refreshCreds(c)
    }
}
