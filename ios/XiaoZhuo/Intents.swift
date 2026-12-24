import AppIntents
import Foundation

// 一鍵語音捷徑：Siri、捷徑 App、iPhone 的動作按鈕都能用，不用先打開 App。
//   「問小桌」：說一句話（Siri 會問你要說什麼），送給電腦上的小桌，等它回答再唸給你聽（最多等 20 秒，來不及就說好了會通知）。
//   「跟小桌通話」：打開 App 直接開始通話，可以一直講。
// 兩個都可以選要送到哪一台電腦，沒選就送到 Windows 那台。

struct ComputerEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "電腦"
    static var defaultQuery = ComputerQuery()
    let id: String
    let name: String
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

struct ComputerQuery: EntityQuery {
    @MainActor func entities(for identifiers: [String]) async throws -> [ComputerEntity] {
        Self.all().filter { identifiers.contains($0.id) }
    }
    @MainActor func suggestedEntities() async throws -> [ComputerEntity] { Self.all() }
    @MainActor func defaultResult() async -> ComputerEntity? {
        Extras.shared.preferred(AppModel.shared.computers).map { ComputerEntity(id: $0.id, name: $0.info.name) }
    }
    @MainActor static func all() -> [ComputerEntity] { AppModel.shared.computers.map { ComputerEntity(id: $0.id, name: $0.info.name) } }
}

struct IntentFailure: Error, CustomLocalizedStringResourceConvertible {
    let message: String
    var localizedStringResource: LocalizedStringResource { "\(message)" }
}

@MainActor private func target(_ e: ComputerEntity?) throws -> ComputerModel {
    let list = AppModel.shared.computers
    if let e, let c = list.first(where: { $0.id == e.id }) { return c }
    guard let c = Extras.shared.preferred(list) else { throw IntentFailure(message: "還沒有配對的電腦，請先打開小桌 App 配對。") }
    return c
}

struct AskXiaoZhuoIntent: AppIntent {
    static var title: LocalizedStringResource = "問小桌"
    static var description = IntentDescription("把一句話送給電腦上的小桌，等它回答再唸給你聽。")
    static var openAppWhenRun = false

    @Parameter(title: "要說的話", requestValueDialog: "要跟小桌說什麼？")
    var text: String

    @Parameter(title: "電腦")
    var computer: ComputerEntity?

    static var parameterSummary: some ParameterSummary { Summary("問小桌：\(\.$text)") { \.$computer } }

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let c = try target(computer)
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { throw IntentFailure(message: "沒有聽到要說的話。") }
        let r: AskResult
        do { r = try await c.api.ask(t, wait: 20) }
        catch { throw IntentFailure(message: "送不到 \(c.info.name)：" + Extras.message(error)) }
        if r.answered {
            let reply = r.reply.count > 600 ? String(r.reply.prefix(600)) + "……完整的內容在 App 裡。" : r.reply
            return .result(dialog: "\(reply)")
        }
        return .result(dialog: "已經交給 \(c.info.name) 的小桌了，它還在處理，回好會推播通知你。")
    }
}

struct TalkToXiaoZhuoIntent: AppIntent {
    static var title: LocalizedStringResource = "跟小桌通話"
    static var description = IntentDescription("打開小桌 App 直接開始通話。")
    static var openAppWhenRun = true

    @Parameter(title: "電腦")
    var computer: ComputerEntity?

    @MainActor
    func perform() async throws -> some IntentResult {
        let c = try target(computer)
        Extras.shared.tab = .chats
        AppModel.shared.path = [c.id]
        c.startCall()
        return .result()
    }
}

struct XiaoZhuoShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: AskXiaoZhuoIntent(),
                    phrases: ["問 \(.applicationName)", "用 \(.applicationName) 問一件事", "Ask \(.applicationName)"],
                    shortTitle: "問小桌", systemImageName: "bubble.left.and.text.bubble.right")
        AppShortcut(intent: TalkToXiaoZhuoIntent(),
                    phrases: ["跟 \(.applicationName) 通話", "打給 \(.applicationName)", "Call \(.applicationName)"],
                    shortTitle: "跟小桌通話", systemImageName: "phone")
    }
}
