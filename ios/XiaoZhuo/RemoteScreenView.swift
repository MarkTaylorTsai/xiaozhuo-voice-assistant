import SwiftUI
import UIKit

// 遠端看螢幕：看電腦目前的畫面（手動重新整理），在圖上點一下 → 先跳確認、顯示那個位置的放大圖 → 才真的送出點擊。
// 也可以打字、按幾個常用鍵。電腦前有人在用時，電腦會先擋下來，這裡問你要不要「還是要送」。
struct RemoteScreenView: View {
    @Environment(AppModel.self) private var model
    @State private var computerId: String?
    @State private var display = 1
    @State private var shot: ScreenShot?
    @State private var image: UIImage?
    @State private var loading = false
    @State private var error: String?
    @State private var tap: TapTarget?
    @State private var text = ""
    @State private var pressEnter = true
    @State private var retry: Retry?
    @State private var notice: String?
    @FocusState private var typing: Bool
    @State private var zoom: CGFloat = 1
    @State private var pan: CGSize = .zero
    @State private var pinchFrom: (zoom: CGFloat, pan: CGSize)?    // 雙指縮放開始時的倍率和位置
    @State private var dragFrom: CGSize?                            // 拖曳開始時的位置
    @State private var box: CGSize = .zero                          // 截圖框的大小（沒放大時圖的大小）

    struct TapTarget: Identifiable {
        let point: CGPoint          // 在截圖上的像素位置
        let size: CGSize            // 截圖大小
        var id: String { "\(point.x),\(point.y)" }
    }
    struct Retry: Identifiable {
        let kind: String
        let body: [String: Any]
        let why: String
        let id = UUID()
    }

    private var computers: [ComputerModel] { model.computers.filter { Extras.shared.supports("screen", $0) } }
    private var computer: ComputerModel? { model.computers.first { $0.id == computerId } }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                ComputerPicker(computers: model.computers, selection: $computerId)
                AdaptiveStack {
                    if let t = shot?.total, t > 1 {
                        Picker("螢幕", selection: $display) { ForEach(1...t, id: \.self) { Text("螢幕 \($0)").tag($0) } }
                            .pickerStyle(.menu)
                    }
                    FlexSpace()
                    Button { Task { await load() } } label: { Label(loading ? "讀取中…" : "重新整理", systemImage: "arrow.clockwise") }
                        .buttonStyle(.bordered).disabled(loading || computer == nil)
                }
                if let u = shot?.user { userLine(u) }
                if let e = error { NoteRow(text: e) }
                if let n = notice { NoteRow(text: n, symbol: "checkmark.circle") }
                if let img = image { screenImage(img) }
                else if loading { ProgressView("截圖中…").frame(maxWidth: .infinity, minHeight: 200) }
                inputArea
            }
            .padding()
        }
        .bottomRoom(90)          // ScrollView 不會自動讓開浮動的分頁列，最下面的按鍵和說明要留空間
        .navigationTitle("遠端看螢幕")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: "\(computerId ?? "")-\(display)") {
            if computerId == nil { computerId = Extras.shared.preferred(model.computers)?.id }
            zoom = 1; pan = .zero                       // 換電腦或換螢幕：回到原尺寸
            await load()
        }
        .sheet(item: $tap) { t in
            if let img = image { ConfirmTap(image: img, target: t) { button, double in
                Task { await act("click", ["display": display, "x": t.point.x, "y": t.point.y, "shotWidth": t.size.width, "shotHeight": t.size.height, "button": button, "double": double]) }
            } }
        }
        .alert("電腦前有人在用", isPresented: Binding(get: { retry != nil }, set: { if !$0 { retry = nil } }), presenting: retry) { r in
            Button("還是要送", role: .destructive) { let b = r.body.merging(["force": true]) { $1 }; Task { await act(r.kind, b) } }
            Button("先不要", role: .cancel) {}
        } message: { r in Text(r.why) }
    }

    private func userLine(_ u: ScreenUser) -> some View {
        Label(u.text, systemImage: u.locked ? "lock.fill" : u.active ? "person.fill" : "person.slash")
            .font(.footnote.weight(u.active ? .semibold : .regular))
    }

    // 縮放：雙指捏合（以手指中間為中心）、點兩下放大或還原、按 ＋／－；放大後單指拖曳移動。
    // 點一下選位置：依目前的倍率和位置換算回截圖上的像素（ZoomMath.toPixel），再跳確認。
    private var zoomed: Bool { zoom > 1.01 }

    private func screenImage(_ img: UIImage) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            zoomBar
            GeometryReader { g in
                Image(uiImage: img)
                    .resizable()
                    .frame(width: g.size.width * zoom, height: g.size.height * zoom)
                    .position(x: g.size.width / 2 + pan.width, y: g.size.height / 2 + pan.height)
                    .onAppear { box = g.size }
                    .onChange(of: g.size) { _, s in box = s; pan = ZoomMath.clampPan(pan, box: s, zoom: zoom) }
            }
            .aspectRatio(img.size.width / max(1, img.size.height), contentMode: .fit)
            .clipped()
            .contentShape(Rectangle())
            // 放大時拖曳是移動截圖；沒放大時讓外面的頁面照常捲動
            .highPriorityGesture(
                DragGesture(minimumDistance: 6)
                    .onChanged { v in
                        let from = dragFrom ?? pan
                        if dragFrom == nil { dragFrom = pan }
                        pan = ZoomMath.clampPan(CGSize(width: from.width + v.translation.width, height: from.height + v.translation.height), box: box, zoom: zoom)
                    }
                    .onEnded { _ in dragFrom = nil },
                including: zoomed ? .all : .subviews
            )
            .onTapGesture(count: 2, coordinateSpace: .local) { p in
                withAnimation(.easeOut(duration: 0.2)) {
                    if zoomed { zoom = 1; pan = .zero }
                    else { let z = ZoomMath.doubleTapZoom; pan = ZoomMath.zoomed(at: p, box: box, fromZoom: zoom, fromPan: pan, toZoom: z); zoom = z }
                }
            }
            .onTapGesture(count: 1, coordinateSpace: .local) { p in
                tap = TapTarget(point: ZoomMath.toPixel(p, box: box, zoom: zoom, pan: pan, pixels: img.size), size: img.size)
            }
            .simultaneousGesture(
                MagnifyGesture()
                    .onChanged { v in
                        let from = pinchFrom ?? (zoom: zoom, pan: pan)
                        if pinchFrom == nil { pinchFrom = from }
                        let z = ZoomMath.clampZoom(from.zoom * v.magnification)
                        pan = ZoomMath.zoomed(at: v.startLocation, box: box, fromZoom: from.zoom, fromPan: from.pan, toZoom: z)
                        zoom = z
                    }
                    .onEnded { _ in pinchFrom = nil }
            )
            .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(.secondary, lineWidth: 1))
            .accessibilityLabel("電腦螢幕截圖，點一下選要點擊的位置；雙指縮放或點兩下放大，放大後可以拖曳")
            if zoomed {
                Label("放大中：拖曳移動，點兩下還原", systemImage: "hand.draw").font(.caption2).foregroundStyle(.secondary)
            }
        }
    }

    private var zoomBar: some View {
        ButtonRow {
            Button { setZoom(zoom / 1.5) } label: { Label("縮小", systemImage: "minus.magnifyingglass") }
                .disabled(!zoomed)
            Text("\(Int((zoom * 100).rounded()))%").font(.footnote.monospacedDigit()).frame(minWidth: 48)
            Button { setZoom(zoom * 1.5) } label: { Label("放大", systemImage: "plus.magnifyingglass") }
                .disabled(zoom >= ZoomMath.maxZoom - 0.01)
            Button { setZoom(1) } label: { Label("原尺寸", systemImage: "arrow.down.right.and.arrow.up.left") }
                .disabled(!zoomed && pan == .zero)
        }
        .buttonStyle(.bordered)
        .labelStyle(.titleAndIcon)
        .font(.footnote)
    }

    // 按鈕縮放：以框的中間為中心
    private func setZoom(_ z: CGFloat) {
        let z1 = ZoomMath.clampZoom(z)
        withAnimation(.easeOut(duration: 0.2)) {
            pan = z1 <= 1.01 ? .zero : ZoomMath.zoomed(at: CGPoint(x: box.width / 2, y: box.height / 2), box: box, fromZoom: zoom, fromPan: pan, toZoom: z1)
            zoom = z1
        }
    }

    private var inputArea: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("打字送到電腦（送到目前游標所在的位置）").font(.footnote).foregroundStyle(.secondary)
            TextField("要打的字", text: $text, axis: .vertical).lineLimit(1...4)
                .textFieldStyle(.roundedBorder).focused($typing)
                .autocorrectionDisabled().textInputAutocapitalization(.never)
            Toggle("打完按 Enter", isOn: $pressEnter).font(.footnote)
            Button { let t = text; Task { await act("type", ["display": display, "text": t, "enter": pressEnter]); text = "" } } label: {
                Label("送出文字", systemImage: "keyboard")
            }
            .buttonStyle(.borderedProminent).disabled(text.isEmpty && !pressEnter)
            Text("常用按鍵").font(.footnote).foregroundStyle(.secondary).padding(.top, 4)
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 92))], spacing: 8) {
                ForEach(RemoteKey.all) { k in
                    Button { Task { await act("key", ["display": display, "keys": k.id]) } } label: {
                        Label(k.title, systemImage: k.icon).font(.footnote).lineLimit(1).minimumScaleFactor(0.8).frame(maxWidth: .infinity)
                    }
                        .buttonStyle(.bordered)
                }
            }
            Text("每次遠端操作，電腦上都會跳通知；打的字不會記在任何紀錄裡。").font(.caption2).foregroundStyle(.secondary)
        }
        .disabled(computer == nil)
    }

    private func show(_ s: ScreenShot) {
        if let j = s.jpeg, let d = Data(base64Encoded: j), let img = UIImage(data: d) { image = img }
        shot = ScreenShot(total: s.total ?? shot?.total, display: s.display, width: s.width, height: s.height, jpeg: nil, at: s.at, user: s.user ?? shot?.user)
    }

    private func load() async {
        guard let c = computer else { return }
        loading = true
        defer { loading = false }
        do {
            let (s, code) = try await c.api.screen(display: display)
            if code == 200 { show(s); error = nil }
            else if code == 404 { error = "這台電腦的小桌還沒更新，沒有遠端看螢幕的功能" }
            else { error = s.error ?? "截圖失敗（\(code)）" }
        } catch { self.error = Extras.message(error) }
    }

    private func act(_ kind: String, _ body: [String: Any]) async {
        guard let c = computer else { return }
        notice = nil
        do {
            let (s, code) = try await c.api.screenAction(kind, body)
            switch code {
            case 200: show(s); error = nil; notice = "已送出：" + (s.done ?? "好了")
            case 409 where s.userActive == true: retry = Retry(kind: kind, body: body, why: s.error ?? "電腦前有人在用")
            default: error = s.error ?? "沒送出去（\(code)）"
            }
        } catch { self.error = Extras.message(error) }
    }
}

struct RemoteKey: Identifiable {
    let id: String              // 送給電腦的按鍵名稱
    let title: String
    let icon: String
    static let all = [RemoteKey(id: "enter", title: "Enter", icon: "return"), RemoteKey(id: "esc", title: "Esc", icon: "escape"),
                      RemoteKey(id: "tab", title: "Tab", icon: "arrow.right.to.line"), RemoteKey(id: "backspace", title: "退格", icon: "delete.left"),
                      RemoteKey(id: "up", title: "上", icon: "arrow.up"), RemoteKey(id: "down", title: "下", icon: "arrow.down"),
                      RemoteKey(id: "left", title: "左", icon: "arrow.left"), RemoteKey(id: "right", title: "右", icon: "arrow.right")]
}

// 點擊前的確認：顯示那個位置附近放大的樣子，中間畫準星。
struct ConfirmTap: View {
    let image: UIImage
    let target: RemoteScreenView.TapTarget
    let send: (String, Bool) -> Void
    @Environment(\.dismiss) private var dismiss

    // 放大圖的範圍：點的位置附近 220×220（截圖像素），貼邊時切掉超出去的部分。
    private var rect: CGRect {
        let side: CGFloat = 220
        return CGRect(x: target.point.x - side / 2, y: target.point.y - side / 2, width: side, height: side)
            .intersection(CGRect(origin: .zero, size: image.size)).integral
    }
    private var crop: UIImage? {
        let s = image.scale, r = rect
        guard r.width > 0, r.height > 0,
              let cg = image.cgImage?.cropping(to: CGRect(x: r.minX * s, y: r.minY * s, width: r.width * s, height: r.height * s)) else { return nil }
        return UIImage(cgImage: cg, scale: s, orientation: image.imageOrientation)
    }
    // 準星在放大圖裡的位置（比例，貼邊時不一定在正中間）。
    private var mark: CGPoint {
        let r = rect
        return CGPoint(x: (target.point.x - r.minX) / max(1, r.width), y: (target.point.y - r.minY) / max(1, r.height))
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 16) {
                Text("要在這裡點一下嗎？").font(.headline)
                if let c = crop {
                    Image(uiImage: c).resizable().interpolation(.medium).scaledToFit()
                        .frame(maxWidth: 300, maxHeight: 300)
                        .overlay(GeometryReader { g in
                            let p = CGPoint(x: mark.x * g.size.width, y: mark.y * g.size.height)
                            ZStack {
                                Circle().strokeBorder(.white, lineWidth: 3).frame(width: 34, height: 34)
                                Circle().strokeBorder(.black, lineWidth: 1.5).frame(width: 34, height: 34)
                                Image(systemName: "plus").font(.system(size: 14, weight: .bold)).foregroundStyle(.black)
                            }
                            .position(p)
                        })
                        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(.secondary))
                }
                Text("位置：(\(Int(target.point.x)), \(Int(target.point.y)))").font(.caption).foregroundStyle(.secondary)
                VStack(spacing: 10) {
                    Button { send("left", false); dismiss() } label: { Label("點一下", systemImage: "cursorarrow.click").frame(maxWidth: .infinity) }
                        .buttonStyle(.borderedProminent)
                    Button { send("left", true); dismiss() } label: { Label("連點兩下", systemImage: "cursorarrow.click.2").frame(maxWidth: .infinity) }
                        .buttonStyle(.bordered)
                    Button { send("right", false); dismiss() } label: { Label("按右鍵", systemImage: "contextualmenu.and.cursorarrow").frame(maxWidth: .infinity) }
                        .buttonStyle(.bordered)
                }
                .padding(.horizontal)
                Spacer()
            }
            .padding(.top)
            .navigationTitle("確認點擊")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } } }
        }
        .presentationDetents([.large])
    }
}
