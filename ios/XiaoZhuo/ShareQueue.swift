import Observation
import SwiftUI
import UIKit

// 從別的 App 分享過來、還沒送到電腦的東西（ShareCore/ShareOutbox.swift）。
// App 打開、連上電腦、之後每 30 秒都會自動接著送；畫面上看得到每一件的狀態，也可以自己按重試或刪掉。
@MainActor @Observable final class ShareQueue {
    static let shared = ShareQueue()
    private(set) var jobs: [ShareJob] = []
    private(set) var progress: [String: Double] = [:]     // 有值 = 正在送
    private var running = false
    private var rerun = false

    func jobs(for computerId: String) -> [ShareJob] { jobs.filter { $0.computerId == computerId } }
    private func reload() { let l = ShareOutbox.all(); if l != jobs { jobs = l } }

    // all：連「要人處理」的也再試一次（剛重新配對、自己按重試）
    func drain(all: Bool = false, only: String? = nil) {
        reload()
        if running { rerun = rerun || all || only != nil; return }
        let todo = jobs.filter { only == nil ? (all || !$0.stopped) : $0.id == only }
        guard !todo.isEmpty else { return }
        running = true
        // 切到別的 App 時還有幾十秒可以把手上這件送完
        let bg = UIApplication.shared.beginBackgroundTask()
        Task {
            for j in todo {
                progress[j.id] = 0
                let r = await ShareSender.deliver(j.id) { p in Task { @MainActor in if self.progress[j.id] != nil { self.progress[j.id] = p } } }
                progress[j.id] = nil
                reload()
                if r == .sent, let c = AppModel.shared.computers.first(where: { $0.info.computerId == j.computerId }), c.conn != .online { await c.sync() }
            }
            running = false
            UIApplication.shared.endBackgroundTask(bg)
            if rerun { rerun = false; drain(all: true) }
        }
    }

    func discard(_ id: String) {
        guard progress[id] == nil, !ShareOutbox.leased(id) else { return }
        ShareOutbox.remove(id)
        ShareReminder.cancel(id)
        reload()
    }
}

// 一件還沒送到的分享：狀態一律圖示＋文字。
struct ShareJobCard: View {
    let job: ShareJob
    @State private var confirm = false

    var body: some View {
        let p = ShareQueue.shared.progress[job.id]
        VStack(alignment: .leading, spacing: 6) {
            Label("分享給 \(job.computerName)：\(job.summary)", systemImage: "square.and.arrow.up").font(.subheadline.bold())
            ForEach(job.items.prefix(3)) { i in
                Label(i.name, systemImage: i.kind == "image" ? "photo" : "doc").font(.caption).lineLimit(1)
            }
            if job.items.count > 3 { Text("還有 \(job.items.count - 3) 個").font(.caption) }
            if !job.text.isEmpty { Text(job.text).font(.caption).lineLimit(3) }
            if let p {
                ProgressView(value: p)
                Label("傳送中 \(Int(p * 100))%", systemImage: "arrow.up.circle").font(.caption)
            } else {
                Label(job.stopped ? "沒送出：\(job.error ?? "")" : "等著送出：\(job.error ?? "還沒開始")，連上會自動重送",
                      systemImage: job.stopped ? "exclamationmark.triangle" : "wifi.exclamationmark").font(.caption)
                HStack {
                    Button { ShareQueue.shared.drain(only: job.id) } label: { Label("重試", systemImage: "arrow.clockwise") }
                    Button(role: .destructive) { confirm = true } label: { Label("刪掉", systemImage: "trash") }
                }
                .buttonStyle(.bordered).controlSize(.small)
            }
        }
        .padding(10)
        .frame(maxWidth: 320, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 12).strokeBorder(Color.secondary, style: StrokeStyle(lineWidth: 1.5, dash: [5, 3])))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("shareJob")
        .confirmationDialog("刪掉這份還沒送出的分享？", isPresented: $confirm, titleVisibility: .visible) {
            Button("刪掉", role: .destructive) { ShareQueue.shared.discard(job.id) }
            Button("留著", role: .cancel) {}
        } message: { Text("只刪手機裡等著傳的這一份，原本 App 裡的檔案不會動。") }
    }
}
