import SwiftUI
import UIKit

// 長按訊息 →「選取部分文字」：整則文字放在可以選取的文字框裡，自己拖選要的那一段，用系統的「拷貝」。
// 上面的按鈕可以直接拷貝選到的那段，或整則拷貝。
struct SelectTextSheet: View {
    let text: String
    @Environment(\.dismiss) private var dismiss
    @State private var selected = ""
    @State private var copied: String?

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 8) {
                Label("按住文字拖曳選取範圍，再按「拷貝選取的」", systemImage: "hand.point.up.left")
                    .font(.footnote).foregroundStyle(.secondary)
                SelectableText(text: text, selected: $selected)
                    .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.secondary.opacity(0.5), lineWidth: 1))
                if let c = copied { Label(c, systemImage: "checkmark.circle").font(.footnote) }
            }
            .padding()
            .navigationTitle("選取文字")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("完成") { dismiss() } }
                ToolbarItemGroup(placement: .bottomBar) {
                    Button { UIPasteboard.general.string = text; copied = "已拷貝整則（\(text.count) 字）" } label: { Label("拷貝整則", systemImage: "doc.on.doc") }
                    Spacer()
                    Button { UIPasteboard.general.string = selected; copied = "已拷貝選取的 \(selected.count) 字" } label: { Label("拷貝選取的", systemImage: "text.badge.checkmark") }
                        .disabled(selected.isEmpty)
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

// 唯讀、可選取的文字框（UITextView），選取範圍改變時回報選到的文字。
struct SelectableText: UIViewRepresentable {
    let text: String
    @Binding var selected: String

    func makeUIView(context: Context) -> UITextView {
        let v = UITextView()
        v.isEditable = false
        v.isSelectable = true
        v.isScrollEnabled = true
        v.font = UIFont.preferredFont(forTextStyle: .body)
        v.adjustsFontForContentSizeCategory = true
        v.dataDetectorTypes = [.link]
        v.backgroundColor = .clear
        v.textContainerInset = UIEdgeInsets(top: 10, left: 6, bottom: 10, right: 6)
        v.delegate = context.coordinator
        v.text = text
        return v
    }
    func updateUIView(_ v: UITextView, context: Context) { if v.text != text { v.text = text } }
    func makeCoordinator() -> Coordinator { Coordinator(self) }

    final class Coordinator: NSObject, UITextViewDelegate {
        let parent: SelectableText
        init(_ p: SelectableText) { parent = p }
        func textViewDidChangeSelection(_ v: UITextView) {
            let r = v.selectedRange
            let s = r.length > 0 ? (v.text as NSString).substring(with: r) : ""
            DispatchQueue.main.async { self.parent.selected = s }
        }
    }
}

extension LocalFile {
    // 附件預覽用的大小（例如「1.2 MB」）
    var sizeText: String {
        let n = (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber)?.int64Value ?? 0
        return ByteCountFormatter.string(fromByteCount: n, countStyle: .file)
    }
}
