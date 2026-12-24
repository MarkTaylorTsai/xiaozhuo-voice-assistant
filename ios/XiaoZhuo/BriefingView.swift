import SwiftUI
import AVFoundation

// 晨間簡報卡：背景工作、今天的提醒和待辦、等你決定的件數。
// 可以按「唸給我聽」：用 iOS 內建的語音合成（台灣中文）唸，App 裡原本的語音播放是通話專用的，所以不沿用。
@MainActor final class Speaker: NSObject, ObservableObject, AVSpeechSynthesizerDelegate {
    static let shared = Speaker()
    @Published var speaking = false
    private let synth = AVSpeechSynthesizer()
    override init() { super.init(); synth.delegate = self }

    func toggle(_ text: String) { speaking ? stop() : speak(text) }
    func speak(_ text: String) {
        // 通話中就用通話原本的音訊設定，不去改它。
        if !AppModel.shared.computers.contains(where: { $0.call != nil }) {
            try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
            try? AVAudioSession.sharedInstance().setActive(true)
        }
        let u = AVSpeechUtterance(string: text)
        u.voice = AVSpeechSynthesisVoice(language: "zh-TW")
        u.rate = AVSpeechUtteranceDefaultSpeechRate * 1.05
        synth.speak(u)
        speaking = true
    }
    func stop() { synth.stopSpeaking(at: .immediate); speaking = false }
    nonisolated func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish u: AVSpeechUtterance) {
        Task { @MainActor in
            self.speaking = false
            // 通話中不要把聲音關掉（通話也用同一個音訊工作階段）。
            if !AppModel.shared.computers.contains(where: { $0.call != nil }) { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
        }
    }
    nonisolated func speechSynthesizer(_ s: AVSpeechSynthesizer, didCancel u: AVSpeechUtterance) {
        Task { @MainActor in self.speaking = false }
    }
}

struct BriefingView: View {
    @Environment(AppModel.self) private var model
    @State private var computerId: String?
    @State private var day: String
    @State private var result: BriefingResult?
    @State private var index: BriefingIndex?
    @State private var error: String?
    @State private var loading = false
    @State private var showSettings = false
    @StateObject private var speaker = Speaker.shared

    init(computerId: String? = nil, day: String = "") {
        _computerId = State(initialValue: computerId)
        _day = State(initialValue: day)
    }

    private var computer: ComputerModel? { model.computers.first { $0.id == computerId } }

    var body: some View {
        List {
            Section { ComputerPicker(computers: model.computers, selection: $computerId) }
                .listRowBackground(Color.clear)
            if let e = error { NoteRow(text: e) }
            if let r = result { card(r) } else if loading { ProgressView("讀取中…") }
            if let idx = index, idx.cards.count > 1 {
                Section("之前的簡報") {
                    ForEach(idx.cards) { c in
                        Button { day = c.id; Task { await load() } } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Label(c.title, systemImage: c.id == result?.card.id ? "checkmark.circle" : "calendar")
                                Text(c.summary).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .bottomRoom()
        .navigationTitle("晨間簡報")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { showSettings = true } label: { Label("設定", systemImage: "clock") }.disabled(result == nil)
            }
        }
        .refreshable { day = ""; await load() }
        .task(id: computerId) {
            if computerId == nil { computerId = Extras.shared.preferred(model.computers)?.id }
            await load()
        }
        .sheet(isPresented: $showSettings) {
            if let c = computer, let s = result?.settings { BriefingSettingsView(c: c, settings: s) { result = nil; await load() } }
        }
        .onDisappear { speaker.stop() }
    }

    @ViewBuilder private func card(_ r: BriefingResult) -> some View {
        let c = r.card
        Section {
            VStack(alignment: .leading, spacing: 8) {
                Text(c.title).font(.title3.bold())
                if r.preview == true { Label("今天的還沒送出，這是現在的預覽", systemImage: "eye").font(.caption).foregroundStyle(.secondary) }
                Text(c.summary).font(.subheadline)
                Button { speaker.toggle(c.speech) } label: {
                    Label(speaker.speaking ? "停止朗讀" : "唸給我聽", systemImage: speaker.speaking ? "stop.circle" : "speaker.wave.2")
                }
                .buttonStyle(.borderedProminent)
            }
            .padding(.vertical, 4)
        }
        ForEach(c.sections) { s in
            Section(s.count.map { "\(s.title)（\($0) 件）" } ?? s.title) {
                ForEach(Array(s.lines.enumerated()), id: \.offset) { _, l in line(l) }
            }
        }
        if let m = c.missing, !m.isEmpty {
            Section("沒找到的資料") { ForEach(m, id: \.self) { NoteRow(text: $0, symbol: "questionmark.circle") } }
        }
        if let full = c.full, !full.isEmpty {
            Section {
                DisclosureGroup("完整內容") { Text(full).font(.footnote).textSelection(.enabled) }
            }
        }
    }

    @ViewBuilder private func line(_ l: BriefingLine) -> some View {
        let icon = l.warn == true ? "exclamationmark.triangle" : (l.icon ?? "circle")
        if let u = l.url, let url = URL(string: u) {
            Link(destination: url) { Label(l.text, systemImage: icon) }
        } else {
            Label(l.text, systemImage: icon).fontWeight(l.warn == true ? .semibold : .regular)
        }
    }

    private func load() async {
        guard let c = computer else { return }
        loading = true
        defer { loading = false }
        do {
            result = try await (day.isEmpty ? c.api.briefing() : c.api.briefing(day: day))
            error = nil
            index = try? await c.api.briefingList()
        } catch { self.error = Extras.message(error); result = nil }
    }
}

// 簡報時間、開關。
struct BriefingSettingsView: View {
    let c: ComputerModel
    @State var settings: BriefingSettings
    let done: () async -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var time = Date()
    @State private var error: String?
    @State private var saving = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Toggle("每天早上推播簡報", isOn: $settings.enabled)
                    DatePicker("時間", selection: $time, displayedComponents: .hourAndMinute)
                } footer: { Text("每天在這個時間整理一次。") }
                Section {
                    Button("現在重做一張並推播給我") {
                        Task { do { _ = try await c.api.briefingNow(push: true); await done(); dismiss() } catch { self.error = Extras.message(error) } }
                    }
                }
                if let e = error { NoteRow(text: e) }
            }
            .navigationTitle("晨間簡報設定")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "儲存中…" : "儲存") { Task { await save() } }.disabled(saving)
                }
            }
            .onAppear {
                let p = settings.at.split(separator: ":").compactMap { Int($0) }
                if p.count == 2 { time = Calendar.current.date(bySettingHour: p[0], minute: p[1], second: 0, of: Date()) ?? Date() }
            }
        }
    }

    private func save() async {
        saving = true
        defer { saving = false }
        let h = Calendar.current.component(.hour, from: time), m = Calendar.current.component(.minute, from: time)
        do {
            _ = try await c.api.briefingSettings(at: String(format: "%02d:%02d", h, m), enabled: settings.enabled)
            await done()
            dismiss()
        } catch { self.error = Extras.message(error) }
    }
}
