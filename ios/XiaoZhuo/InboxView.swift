import SwiftUI

// 「需要你決定」的回一句話（原本「待你決定」分頁的畫面已經併進「待辦事項」分頁，見 TodoView.swift）。
// 回一句話：寫完按送出。
struct WriteReply: View {
    let target: DecisionTarget
    let send: (String) async -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var sending = false
    @FocusState private var focus: Bool

    var body: some View {
        NavigationStack {
            Form {
                Section("要回覆的事") {
                    Text(target.item.title)
                    if let bg = target.item.background, !bg.isEmpty { Text(bg).font(.footnote).foregroundStyle(.secondary) }
                }
                Section {
                    TextField("例如：先不要，等我看過內容", text: $text, axis: .vertical)
                        .lineLimit(3...8).focused($focus)
                } footer: {
                    Text("開頭寫「可以」「同意」「好」會當成同意；其他都當成先不做，並把你這句話轉過去。")
                }
            }
            .navigationTitle("回一句話")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(sending ? "送出中…" : "送出") {
                        sending = true
                        Task { await send(text.trimmingCharacters(in: .whitespacesAndNewlines)); dismiss() }
                    }
                    .disabled(sending || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .onAppear { focus = true }
        }
    }
}
