import SwiftUI

// 主機狀態燈：電腦那邊有設定主機檢查才會出現。
// 正常＝打勾圓圈、異常＝八角形叉叉、剛剛沒回應＝圓圈驚嘆號，一定配文字；不靠紅綠色分辨。
struct HostsView: View {
    @Environment(AppModel.self) private var model
    @State private var extras = Extras.shared
    @State private var checking = false

    private var computers: [ComputerModel] { model.computers.filter { extras.supports("hosts", $0) } }
    private var selected: ComputerModel? {
        computers.first { $0.id == extras.hostsComputer } ?? extras.preferred(computers)
    }

    var body: some View {
        @Bindable var extras = extras
        ScrollViewReader { proxy in
        List {
            if computers.count > 1 {
                Section {
                    Picker("從哪一台看", selection: Binding(get: { selected?.id }, set: { extras.hostsComputer = $0 })) {
                        ForEach(computers) { c in Text("\(c.info.name) 檢查的").tag(Optional(c.id)) }
                    }
                    .pickerStyle(.segmented)
                }
                .listRowBackground(Color.clear)
            }
            if let c = selected {
                if let b = extras.hosts[c.id] { board(b, c) }
                else if let e = extras.errors["hosts|" + c.id] { NoteRow(text: e) }
                else { ProgressView("讀取中…") }
            } else if model.computers.isEmpty {
                NoteRow(text: "還沒有配對的電腦", symbol: "desktopcomputer")
            } else {
                NoteRow(text: "電腦的小桌還沒更新，沒有主機狀態功能", symbol: "arrow.down.circle")
            }
            Color.clear.frame(height: 1).listRowBackground(Color.clear).id("end")
        }
        .debugHook { a, _ in if a == "bottom" { proxy.scrollTo("end", anchor: .bottom) } }
        }
        .bottomRoom()
        .navigationTitle("主機狀態")
        .refreshable { if let c = selected { await extras.refreshHosts(c, now: true) } }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    guard let c = selected else { return }
                    checking = true
                    Task { await extras.refreshHosts(c, now: true); checking = false }
                } label: { Label(checking ? "檢查中…" : "馬上檢查", systemImage: "arrow.clockwise") }
                .disabled(checking || selected == nil)
            }
        }
    }

    @ViewBuilder private func board(_ b: HostBoard, _ c: ComputerModel) -> some View {
        Section {
            Label {
                VStack(alignment: .leading, spacing: 2) {
                    Text(b.summary.text).font(.headline)
                    Text("上次檢查 \(b.date.formatted(date: .omitted, time: .shortened))，每 \(b.minutes) 分鐘看一次").font(.caption).foregroundStyle(.secondary)
                }
            } icon: { Image(systemName: b.summary.bad > 0 ? "xmark.octagon.fill" : "checkmark.seal.fill").font(.title2).dynamicTypeSize(...DynamicTypeSize.xxxLarge) }
            if let n = b.note { NoteRow(text: n, symbol: "info.circle") }
        }
        if !b.owner.text.isEmpty { Section("主機現在給誰用") {
            Label {
                VStack(alignment: .leading, spacing: 2) {
                    Text(b.owner.text).font(.subheadline.weight(.semibold))
                    Text(b.owner.schedule).font(.caption).foregroundStyle(.secondary)
                }
            } icon: { Image(systemName: b.owner.lent ? "arrow.left.arrow.right.circle" : "person.crop.circle") }
        } }
        let groups = b.checks.reduce(into: [String]()) { if !$0.contains($1.group) { $0.append($1.group) } }
        ForEach(groups, id: \.self) { g in
            Section(g) {
                ForEach(b.checks.filter { $0.group == g }) { x in check(x) }
            }
        }
    }

    private func check(_ x: HostCheck) -> some View {
        DisclosureGroup {
            ForEach(Array(x.details.enumerated()), id: \.offset) { _, d in
                AdaptiveStack(vAlign: .firstTextBaseline) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        if let ok = d.ok { Image(systemName: ok ? "checkmark" : "xmark").font(.caption).accessibilityLabel(ok ? "正常" : "異常") }
                        Text(d.label).foregroundStyle(.secondary)
                    }
                    FlexSpace(minLength: 4)
                    Text(d.value).multilineTextAlignment(.leading)
                }
                .font(.footnote)
            }
            if let s = x.since, x.bad {
                Text("從 \(Date(timeIntervalSince1970: s / 1000).formatted(date: .omitted, time: .shortened)) 開始異常").font(.caption).foregroundStyle(.secondary)
            }
        } label: {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: x.symbol).font(.title3).dynamicTypeSize(...DynamicTypeSize.xxxLarge).frame(width: 28)
                VStack(alignment: .leading, spacing: 4) {
                    AdaptiveStack(vAlign: .firstTextBaseline) {
                        Text(x.name).font(.subheadline.weight(.semibold))
                        FlexSpace(minLength: 4)
                        // 狀態標籤：文字一定完整，不被長名稱擠掉
                        Text(x.label).font(.caption.bold()).lineLimit(1).fixedSize()
                            .padding(.horizontal, 8).padding(.vertical, 2)
                            .overlay(Capsule().strokeBorder(.primary, style: StrokeStyle(lineWidth: 1, dash: x.bad ? [] : [3, 2])))
                    }
                    // 異常、剛剛沒回應才多寫原因；正常的不重複「正常」兩次
                    if x.bad || x.flaky == true { Text(x.text).font(.caption).foregroundStyle(.secondary) }
                }
            }
        }
    }
}
