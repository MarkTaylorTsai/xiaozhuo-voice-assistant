import SwiftUI
import UserNotifications

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
        Task { @MainActor in AppModel.shared.setPushToken(hex) }
    }
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {}
    // 背景推播（不跳通知）：電腦送來最新的摘要數字，更新小工具。
    func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any]) async -> UIBackgroundFetchResult {
        guard userInfo["summary"] != nil else { return .noData }
        await MainActor.run { Extras.shared.apply(push: userInfo) }
        return .newData
    }
    // App 開著的時候：聊天訊息即時連線已經帶進來了，不用再跳通知；
    // 待你決定、主機狀態、晨間簡報還是跳一下（不然開著別的分頁會看不到），同時更新那一頁。
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        let info = notification.request.content.userInfo
        let kind = info["kind"] as? String ?? ""
        guard ["inbox", "hosts", "briefing", "creds"].contains(kind) else { return [] }
        let cid = info["computerId"] as? String
        await MainActor.run {
            let x = Extras.shared
            if let c = AppModel.shared.computers.first(where: { $0.info.computerId == cid }) {
                Task { if kind == "inbox" { await x.refreshInbox(c) } else if kind == "hosts" { await x.refreshHosts(c) } else if kind == "creds" { await x.refreshCreds(c) } }
            }
        }
        // 正開著那台電腦的對話：卡片已經出現在眼前，不用再跳通知
        if kind == "creds", await MainActor.run(body: { Extras.shared.tab == .chats && AppModel.shared.path.last.flatMap { AppModel.shared.find($0) }?.info.computerId == cid }) { return [] }
        return [.banner, .list, .sound]
    }
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let info = response.notification.request.content.userInfo
        let id = info["computerId"] as? String
        await MainActor.run {
            if !Extras.shared.open(push: info) { Extras.shared.tab = .chats; AppModel.shared.open(computerId: id) }
        }
    }
}

@main
struct XiaoZhuoApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var model = AppModel.shared
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            MainTabs()
                .environment(model)
                .onOpenURL { url in if !Extras.shared.handle(url: url) { model.handle(url: url) } }
                .onChange(of: phase, initial: true) { _, p in model.setActive(p == .active) }
                #if DEBUG
                .onAppear { Debug.startPolling(model) }
                #endif
        }
    }
}
