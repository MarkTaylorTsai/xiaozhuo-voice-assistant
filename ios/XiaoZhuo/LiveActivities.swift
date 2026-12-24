import ActivityKit
import Foundation

// 即時動態（鎖定畫面、動態島）：長時間的背景工作顯示標題和目前步驟。
//   - 「遠端開始」權杖（iOS 17.2 起）交給每台電腦：工作跑超過兩分鐘，電腦直接用推播開一個，App 不用開著。
//   - 每個即時動態的「更新」權杖交給那台電腦：之後每一步都由電腦推播更新，做完推「結束」。
//   - 舊一點的 iOS（17.0、17.1）沒有遠端開始：App 開著時看到跑超過兩分鐘的工作，自己開一個。
@MainActor final class LiveActivities {
    static let shared = LiveActivities()
    private var started = false
    private var watching: Set<String> = []
    private var startToken: String?

    func start() {
        guard !started else {
            if let t = startToken { Task { await sendStartToken(t) } }       // 新配對的電腦也要拿到
            return
        }
        started = true
        if #available(iOS 17.2, *) {
            Task {
                for await data in Activity<XiaoZhuoTaskAttributes>.pushToStartTokenUpdates {
                    let hex = data.map { String(format: "%02x", $0) }.joined()
                    startToken = hex
                    await sendStartToken(hex)
                }
            }
        }
        Task { for await a in Activity<XiaoZhuoTaskAttributes>.activityUpdates { watch(a) } }
        for a in Activity<XiaoZhuoTaskAttributes>.activities { watch(a) }
    }

    private func sendStartToken(_ hex: String) async {
        for c in AppModel.shared.computers { try? await c.api.activityToken(kind: "start-token", token: hex) }
    }

    private func computer(_ a: XiaoZhuoTaskAttributes) -> ComputerModel? {
        AppModel.shared.computers.first { $0.info.computerId == a.computerId }
    }

    private func watch(_ a: Activity<XiaoZhuoTaskAttributes>) {
        guard !watching.contains(a.id) else { return }
        watching.insert(a.id)
        let attrs = a.attributes
        Task {
            for await data in a.pushTokenUpdates {
                let hex = data.map { String(format: "%02x", $0) }.joined()
                try? await computer(attrs)?.api.activityToken(kind: "update-token", token: hex, task: attrs.task)
            }
        }
        Task {
            for await s in a.activityStateUpdates where s == .dismissed || s == .ended {
                try? await computer(attrs)?.api.activityToken(kind: "ended", task: attrs.task)
                watching.remove(a.id)
                break
            }
        }
    }

    // App 開著時呼叫：沒有遠端開始的舊 iOS，自己替跑很久的工作開即時動態；已經結束的工作把即時動態收掉。
    func scan() {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        for c in AppModel.shared.computers {
            for t in c.board?.tasks ?? [] where t.place == "here" {
                let existing = Activity<XiaoZhuoTaskAttributes>.activities.first { $0.attributes.computerId == c.info.computerId && $0.attributes.task == t.key }
                if t.running {
                    var remote = false
                    if #available(iOS 17.2, *) { remote = startToken != nil }
                    guard existing == nil, !remote, t.elapsed() >= 120 else { continue }
                    let attrs = XiaoZhuoTaskAttributes(computer: c.info.name, computerId: c.info.computerId, task: t.key)
                    _ = try? Activity.request(attributes: attrs, content: .init(state: Self.state(t), staleDate: nil), pushType: .token)
                } else if let a = existing, a.activityState == .active {
                    Task { await a.end(.init(state: Self.state(t), staleDate: nil), dismissalPolicy: .after(Date().addingTimeInterval(15 * 60))) }
                }
            }
        }
    }

    static func state(_ t: WorkTask) -> XiaoZhuoTaskAttributes.ContentState {
        XiaoZhuoTaskAttributes.ContentState(title: t.title, step: t.steps.last?.label ?? (t.running ? "剛開始，還在想" : ""), steps: t.steps.count,
                                          status: t.status, statusText: TaskText.status(t.shownStatus), startedAt: t.started / 1000,
                                          endedAt: t.ended > 0 ? t.ended / 1000 : 0)
    }
}
