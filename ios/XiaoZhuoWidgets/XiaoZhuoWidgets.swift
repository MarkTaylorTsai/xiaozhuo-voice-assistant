import ActivityKit
import SwiftUI
import WidgetKit

// 小工具（主畫面、鎖定畫面）和即時動態。資料是 App 寫進 App Group 的摘要（Shared/XiaoZhuoShared.swift），
// 小工具自己不連網路、不碰金鑰。狀態一律用不同形狀的圖示加文字，不靠顏色。

struct GlanceEntry: TimelineEntry {
    let date: Date
    let snap: GlanceSnapshot
}

struct GlanceProvider: TimelineProvider {
    func placeholder(in context: Context) -> GlanceEntry {
        GlanceEntry(date: Date(), snap: GlanceSnapshot(computers: [ComputerGlance(computerId: "x", name: "Windows", running: 1, runningTitles: ["整理會議記錄"], pending: 2,
                                                                                  pendingTitles: ["要刪除舊檔案嗎？"], hostsTotal: 5, hostsBad: 0, hostsText: "5 項都正常",
                                                                                  badNames: [], owner: "", at: Date())], updated: Date()))
    }
    func getSnapshot(in context: Context, completion: @escaping (GlanceEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : GlanceEntry(date: Date(), snap: SharedStore.load()))
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<GlanceEntry>) -> Void) {
        // App 收到電腦的摘要就會叫小工具重畫；這裡另外每 15 分鐘看一次（只是重讀 App 存的資料）。
        completion(Timeline(entries: [GlanceEntry(date: Date(), snap: SharedStore.load())], policy: .after(Date().addingTimeInterval(15 * 60))))
    }
}

struct GlanceView: View {
    @Environment(\.widgetFamily) private var family
    let entry: GlanceEntry
    private var s: GlanceSnapshot { entry.snap }
    private var hostsSymbol: String { s.hostsTotal == 0 ? "questionmark.circle" : s.hostsBad > 0 ? "xmark.octagon" : "checkmark.seal" }
    private var stale: Bool { s.updated < Date().addingTimeInterval(-3 * 3600) }

    var body: some View {
        switch family {
        case .accessoryInline:
            Text("工作 \(s.running)・待決定 \(s.pending)・\(s.hostsBad > 0 ? "主機異常" : "主機正常")")
        case .accessoryCircular:
            VStack(spacing: 0) {
                Image(systemName: s.pending > 0 ? "questionmark.bubble" : "checkmark.bubble")
                Text("\(s.pending)").font(.headline)
                Text("待決定").font(.system(size: 8))
            }
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 1) {
                Label("進行中 \(s.running) 件", systemImage: "hourglass")
                Label("待決定 \(s.pending) 件", systemImage: "questionmark.bubble")
                Label(s.hostsBad > 0 ? "主機 \(s.hostsBad) 項異常" : "主機都正常", systemImage: hostsSymbol)
            }
            .font(.caption)
        case .systemSmall:
            VStack(alignment: .leading, spacing: 6) {
                Text("小桌").font(.headline)
                Label("進行中 \(s.running)", systemImage: "hourglass")
                Label("待決定 \(s.pending)", systemImage: "questionmark.bubble")
                Label(s.hostsBad > 0 ? "\(s.hostsBad) 項異常" : "主機正常", systemImage: hostsSymbol)
                Spacer(minLength: 0)
                Text(stale ? "資料可能是舊的" : "更新 \(s.updated.formatted(date: .omitted, time: .shortened))").font(.caption2).foregroundStyle(.secondary)
            }
            .font(.subheadline)
        default:
            HStack(alignment: .top, spacing: 14) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("小桌").font(.headline)
                    Label("進行中 \(s.running)", systemImage: "hourglass")
                    Label("待決定 \(s.pending)", systemImage: "questionmark.bubble")
                    Label(s.hostsLine, systemImage: hostsSymbol)
                    Spacer(minLength: 0)
                    Text(stale ? "資料可能是舊的" : "更新 \(s.updated.formatted(date: .omitted, time: .shortened))").font(.caption2).foregroundStyle(.secondary)
                }
                .font(.subheadline)
                VStack(alignment: .leading, spacing: 4) {
                    let titles = s.computers.flatMap(\.pendingTitles).prefix(2)
                    let running = s.computers.flatMap(\.runningTitles).prefix(2)
                    ForEach(Array(running.enumerated()), id: \.offset) { _, t in Label(t, systemImage: "hourglass").lineLimit(1) }
                    ForEach(Array(titles.enumerated()), id: \.offset) { _, t in Label(t, systemImage: "questionmark.bubble").lineLimit(1) }
                    if !s.badNames.isEmpty { Label(s.badNames.joined(separator: "、"), systemImage: "xmark.octagon").lineLimit(2) }
                    if !s.owner.isEmpty { Label("主機：\(s.owner)", systemImage: "cpu").lineLimit(1) }
                }
                .font(.caption)
            }
        }
    }
}

struct StatusWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "XiaoZhuoStatus", provider: GlanceProvider()) { entry in
            GlanceView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
                .widgetURL(URL(string: entry.snap.pending > 0 ? "xiaozhuoapp://tab/inbox" : entry.snap.hostsBad > 0 ? "xiaozhuoapp://tab/hosts" : "xiaozhuoapp://tab/chats"))
        }
        .configurationDisplayName("小桌狀態")
        .description("進行中的工作、等你決定的事、主機狀態。")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryCircular, .accessoryInline])
    }
}

// ── 即時動態 ─────────────────────────────────────────────────
struct TaskLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: XiaoZhuoTaskAttributes.self) { context in
            LockScreenTask(attrs: context.attributes, state: context.state)
                .padding()
                .activityBackgroundTint(Color(.systemBackground).opacity(0.85))
                .widgetURL(URL(string: "xiaozhuoapp://tab/chats"))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Label(context.state.statusText, systemImage: context.state.symbol).font(.caption)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    taskClock(context.state).font(.caption.monospacedDigit())
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(context.state.title).font(.subheadline.bold()).lineLimit(1)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(context.state.step.isEmpty ? "—" : context.state.step).font(.caption).lineLimit(2)
                }
            } compactLeading: {
                Image(systemName: context.state.symbol)
            } compactTrailing: {
                taskClock(context.state).monospacedDigit().frame(maxWidth: 52)
            } minimal: {
                Image(systemName: context.state.symbol)
            }
        }
    }
}

@ViewBuilder func taskClock(_ s: XiaoZhuoTaskAttributes.ContentState) -> some View {
    if s.running { Text(s.startDate, style: .timer) }
    else { Text(s.statusText) }
}

struct LockScreenTask: View {
    let attrs: XiaoZhuoTaskAttributes
    let state: XiaoZhuoTaskAttributes.ContentState
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Label(state.statusText, systemImage: state.symbol).font(.caption.bold())
                Spacer()
                Text(attrs.computer).font(.caption).foregroundStyle(.secondary)
            }
            Text(state.title).font(.headline).lineLimit(1)
            HStack(alignment: .firstTextBaseline) {
                Image(systemName: "arrow.turn.down.right").font(.caption)
                Text(state.step.isEmpty ? "—" : state.step).font(.subheadline).lineLimit(2)
                Spacer()
                if state.running { Text(state.startDate, style: .timer).font(.caption.monospacedDigit()) }
            }
            Text("第 \(state.steps) 步").font(.caption2).foregroundStyle(.secondary)
        }
    }
}

@main
struct XiaoZhuoWidgetBundle: WidgetBundle {
    var body: some Widget {
        StatusWidget()
        TaskLiveActivity()
    }
}
