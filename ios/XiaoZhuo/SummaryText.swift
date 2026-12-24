import SwiftUI
import UIKit

// 待驗收的摘要：一段一塊、段落之間空開；編號和・、→ 做成凸排（記號在左，換行的字對齊文字開頭），點和點之間留一點行距。
// 每一行可以長按拷貝；下面有「選取部分文字」（自己拖選一段）和「拷貝整段」。
struct SummaryText: View {
    let text: String
    var font: Font = .body
    @State private var selecting = false
    @State private var copied = false

    var body: some View {
        let paras = SummaryLayout.paragraphs(text)
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 12) {
                if paras.isEmpty { Text("（沒有摘要）").foregroundStyle(.secondary) }
                ForEach(Array(paras.enumerated()), id: \.offset) { _, p in
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(Array(p.enumerated()), id: \.offset) { _, l in lineView(l) }
                    }
                }
            }
            .font(font)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            HStack(spacing: 18) {
                Button { selecting = true } label: { Label("選取部分文字", systemImage: "text.cursor") }
                Button { UIPasteboard.general.string = text; copied = true } label: {
                    Label(copied ? "已拷貝" : "拷貝整段", systemImage: copied ? "checkmark.circle" : "doc.on.doc")
                }
            }
            .font(.footnote)
            .buttonStyle(.borderless)
        }
        .sheet(isPresented: $selecting) { SelectTextSheet(text: text) }
    }

    @ViewBuilder private func lineView(_ l: SummaryLayout.Line) -> some View {
        if l.marker.isEmpty {
            Text(verbatim: l.text).fixedSize(horizontal: false, vertical: true)
        } else {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(verbatim: l.marker).monospacedDigit().frame(minWidth: 22, alignment: .trailing)
                Text(verbatim: l.text).fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .combine)
        }
    }
}
