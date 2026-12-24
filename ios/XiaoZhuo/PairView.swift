import AVFoundation
import SwiftUI

// 配對：掃電腦上的 QR code（或貼上配對連結）→ 確認是哪一台、哪個網址 → 配對。
// 從網址打開的配對連結一定先問過你，免得別人用一個連結把 App 接到他的伺服器。
struct PairView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State var link: PairLink?
    @State private var pasted = ""
    @State private var deviceName = UIDevice.current.model == "iPhone" ? "我的 iPhone" : UIDevice.current.name
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Group {
                if let link { confirm(link) } else { scan }
            }
            .navigationTitle("配對電腦")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } } }
        }
    }

    private var scan: some View {
        VStack(spacing: 16) {
            QRScanner { text in
                if let u = URL(string: text), let l = PairLink(u) { link = l } else { error = "這不是小桌的配對 QR code。" }
            }
            .frame(height: 320)
            .clipShape(RoundedRectangle(cornerRadius: 16))
            .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(.secondary, lineWidth: 1))
            Text("掃電腦上小桌配對視窗裡的 QR code").font(.headline)
            HStack {
                TextField("或貼上配對連結（xiaozhuoapp://pair…）", text: $pasted).textFieldStyle(.roundedBorder).autocorrectionDisabled().textInputAutocapitalization(.never)
                Button("確定") {
                    if let u = URL(string: pasted.trimmingCharacters(in: .whitespacesAndNewlines)), let l = PairLink(u) { link = l } else { error = "連結格式不對。" }
                }
                .disabled(pasted.isEmpty)
            }
            if let error { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.secondary) }
            Spacer()
        }
        .padding()
    }

    private func confirm(_ l: PairLink) -> some View {
        Form {
            Section("要配對的電腦") {
                LabeledContent("名稱", value: l.name)
                LabeledContent("網址", value: l.host)
                LabeledContent("配對碼", value: l.code)
            }
            Section {
                TextField("這支手機的名稱", text: $deviceName)
            } header: { Text("這支手機在電腦上叫什麼") } footer: {
                Text("確定這是你自己電腦上的小桌再按配對。配對之後，這支手機能完全操作那台電腦的小桌。")
            }
            if let error { Section { Label(error, systemImage: "exclamationmark.triangle") } }
            Section {
                Button {
                    busy = true
                    error = nil
                    Task {
                        do {
                            let c = try await model.pair(l, deviceName: deviceName.isEmpty ? "iPhone" : deviceName)
                            dismiss()
                            model.path = [c.id]
                        } catch {
                            self.error = (error as? ApiError)?.message ?? error.localizedDescription
                        }
                        busy = false
                    }
                } label: {
                    Group {
                        if busy { Label { Text("配對中…") } icon: { ProgressView() } } else { Label("配對", systemImage: "link") }
                    }
                    .font(.headline)
                    .formRow()
                }
                .disabled(busy)
                // 次要動作：一般字重、不同圖示，跟「配對」用文字＋圖示＋字重區分，不只靠顏色。
                Button { link = nil; error = nil } label: {
                    Label("重新掃描", systemImage: "qrcode.viewfinder").formRow()
                }
                .disabled(busy)
            }
        }
    }
}

// 表單裡的按鈕列：整列置中、整列都能點，分隔線從列的左邊開始，
// 不會跟著置中的文字縮進去（List 預設把分隔線對齊到第一段文字）。
private struct FormRow: ViewModifier {
    func body(content: Content) -> some View {
        content
            .frame(maxWidth: .infinity, minHeight: 44)
            .contentShape(Rectangle())
            .alignmentGuide(.listRowSeparatorLeading) { d in d[.leading] }
    }
}

extension View {
    func formRow() -> some View { modifier(FormRow()) }
}

struct QRScanner: UIViewControllerRepresentable {
    let found: (String) -> Void
    func makeUIViewController(context: Context) -> ScannerVC { let v = ScannerVC(); v.found = found; return v }
    func updateUIViewController(_ vc: ScannerVC, context: Context) {}

    final class ScannerVC: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
        var found: ((String) -> Void)?
        private let session = AVCaptureSession()
        private var preview: AVCaptureVideoPreviewLayer?
        private var done = false

        override func viewDidLoad() {
            super.viewDidLoad()
            view.backgroundColor = .black
            AVCaptureDevice.requestAccess(for: .video) { ok in
                DispatchQueue.main.async { ok ? self.setup() : self.note("沒有相機權限：請到「設定 → 小桌」打開相機，或貼上配對連結。") }
            }
        }
        private func note(_ s: String) {
            let l = UILabel()
            l.text = s; l.textColor = .white; l.numberOfLines = 0; l.textAlignment = .center
            l.frame = view.bounds.insetBy(dx: 20, dy: 20); l.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            view.addSubview(l)
        }
        private func setup() {
            guard let dev = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: dev), session.canAddInput(input) else {
                note("這台裝置沒有相機，請貼上配對連結。"); return
            }
            session.addInput(input)
            let out = AVCaptureMetadataOutput()
            guard session.canAddOutput(out) else { return }
            session.addOutput(out)
            out.setMetadataObjectsDelegate(self, queue: .main)
            out.metadataObjectTypes = [.qr]
            let p = AVCaptureVideoPreviewLayer(session: session)
            p.videoGravity = .resizeAspectFill
            p.frame = view.bounds
            view.layer.addSublayer(p)
            preview = p
            DispatchQueue.global(qos: .userInitiated).async { self.session.startRunning() }
        }
        override func viewDidLayoutSubviews() { super.viewDidLayoutSubviews(); preview?.frame = view.bounds }
        override func viewWillDisappear(_ animated: Bool) { super.viewWillDisappear(animated); session.stopRunning() }
        func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
            guard !done, let s = (objects.first as? AVMetadataMachineReadableCodeObject)?.stringValue else { return }
            done = true
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            found?(s)
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { self.done = false }
        }
    }
}
