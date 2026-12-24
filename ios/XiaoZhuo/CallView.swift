import SwiftUI

struct CallView: View {
    let s: CallSession

    var body: some View {
        VStack(spacing: 28) {
            Spacer()
            Image(systemName: "desktopcomputer").font(.system(size: 64))
            Text(s.name).font(.largeTitle.bold())
            phaseLabel.font(.title3)
            if case .ended = s.phase {} else {
                TimelineView(.periodic(from: s.started, by: 1)) { ctx in
                    Text(Duration.seconds(max(0, ctx.date.timeIntervalSince(s.started))).formatted(.time(pattern: .minuteSecond)))
                        .font(.title3.monospacedDigit()).foregroundStyle(.white.opacity(0.7))
                }
            }
            VStack(alignment: .leading, spacing: 10) {
                if !s.heard.isEmpty { Label { Text(s.heard) } icon: { Image(systemName: "person.wave.2") } }
                if !s.said.isEmpty { Label { Text(s.said).lineLimit(6) } icon: { Image(systemName: "desktopcomputer") } }
            }
            .font(.body)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 28)
            Spacer()
            if case .ended(let why) = s.phase {
                if !why.isEmpty { Label(why, systemImage: "exclamationmark.triangle").padding(.horizontal) }
                Button { s.close() } label: { Label("關閉", systemImage: "xmark").frame(minWidth: 160).padding(.vertical, 6) }
                    .buttonStyle(.borderedProminent).tint(.white).foregroundStyle(.black).controlSize(.large)
            } else {
                HStack(spacing: 60) {
                    VStack(spacing: 8) {
                        Button { s.muted.toggle() } label: {
                            Image(systemName: s.muted ? "mic.slash.fill" : "mic.fill").font(.title).frame(width: 72, height: 72)
                                .background(Circle().strokeBorder(.white, lineWidth: s.muted ? 3 : 1))
                        }
                        Text(s.muted ? "取消靜音" : "靜音").font(.caption)
                    }
                    VStack(spacing: 8) {
                        Button { s.hangup() } label: {
                            Image(systemName: "phone.down.fill").font(.title).frame(width: 72, height: 72).background(Circle().fill(.red))
                        }
                        Text("掛斷").font(.caption)
                    }
                }
            }
            Spacer().frame(height: 30)
        }
        .foregroundStyle(.white)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(white: 0.1).ignoresSafeArea())
        .tint(.white)
    }

    @ViewBuilder private var phaseLabel: some View {
        switch s.phase {
        case .connecting: Label("撥號中…", systemImage: "phone.arrow.up.right")
        case .listening: Label(s.muted ? "已靜音" : "請說話", systemImage: s.muted ? "mic.slash" : "ear")
        case .hearing: Label("聽你說…", systemImage: "waveform")
        case .thinking: Label("小桌想一下…", systemImage: "ellipsis")
        case .speaking: Label("小桌說話中（直接說話可以打斷）", systemImage: "speaker.wave.2")
        case .ended: Label("通話結束", systemImage: "phone.down")
        }
    }
}
