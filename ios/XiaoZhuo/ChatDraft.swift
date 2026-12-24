import SwiftUI
import UIKit

// ── 輸入框草稿 ─────────────────────────────────────────────
// 每台電腦一份，存在 UserDefaults。打字時等停下來 0.6 秒才寫；
// 離開聊天畫面、App 進背景時馬上寫。按下送出後先記住那一則（cid + 文字），
// 確定電腦收到（聊天紀錄裡出現同一個 cid）才清掉；送到之前 App 被關掉，
// 重開時會把那段文字放回輸入框。
struct ChatDraftState: Codable, Equatable {
    var text = ""          // 輸入框目前的內容
    var cid: String?       // 已經按送出、還沒確定送到的那則（Pending.id）
    var sent = ""          // 那則的文字
}

@MainActor final class ChatDraftStore {
    private let key: String
    private(set) var state: ChatDraftState
    private var timer: Task<Void, Never>?

    init(computer id: String) {
        key = Self.key(id)
        state = UserDefaults.standard.data(forKey: key).flatMap { try? JSONDecoder().decode(ChatDraftState.self, from: $0) } ?? ChatDraftState()
    }

    static func key(_ id: String) -> String { "chatDraft.\(id)" }

    // 取消配對時：草稿一起丟掉
    func discardAll() {
        timer?.cancel()
        timer = nil
        state = ChatDraftState()
        UserDefaults.standard.removeObject(forKey: key)
    }

    func typed(_ t: String) {
        guard t != state.text else { return }
        state.text = t
        timer?.cancel()
        timer = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(600))
            guard !Task.isCancelled else { return }
            self?.write()
        }
    }

    func sending(_ t: String, cid: String) {
        state.cid = cid
        state.sent = t
        state.text = ""
        flush()
    }

    func restoreSent(into t: String) {
        state.text = t
        state.sent = ""
        flush()
    }

    func clearSent() {
        guard state.cid != nil || !state.sent.isEmpty else { return }
        state.cid = nil
        state.sent = ""
        flush()
    }

    func flush() {
        timer?.cancel()
        timer = nil
        write()
    }

    private func write() {
        if state == ChatDraftState() { UserDefaults.standard.removeObject(forKey: key) }
        else if let d = try? JSONEncoder().encode(state) { UserDefaults.standard.set(d, forKey: key) }
    }
}

// ── 點輸入列以外的地方收鍵盤 ─────────────────────────────────
// 在視窗上掛一個點一下的手勢（不攔觸控，其他按鈕、連結、長按照常運作），
// 碰到輸入框本身或 keep 範圍（整條輸入列：附加、送出、錄音鍵）就不理。
// 上方導覽列也在同一個視窗裡，所以點那裡一樣會收。
struct KeyboardDismissOnTap: UIViewRepresentable {
    var keep: [CGRect]     // 視窗座標

    func makeUIView(context: Context) -> Host {
        let v = Host()
        v.isUserInteractionEnabled = false
        v.keep = keep
        return v
    }
    func updateUIView(_ v: Host, context: Context) { v.keep = keep }
    static func dismantleUIView(_ v: Host, coordinator: ()) { v.detach() }

    final class Host: UIView, UIGestureRecognizerDelegate {
        var keep: [CGRect] = []
        private var tap: UITapGestureRecognizer?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            detach()
            guard let w = window else { return }
            let t = UITapGestureRecognizer(target: self, action: #selector(tapped))
            t.cancelsTouchesInView = false
            t.delaysTouchesBegan = false
            t.delaysTouchesEnded = false
            t.delegate = self
            w.addGestureRecognizer(t)
            tap = t
        }

        func detach() {
            if let t = tap { t.view?.removeGestureRecognizer(t) }
            tap = nil
        }

        @objc private func tapped() { window?.endEditing(true) }

        func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            var v = touch.view
            while let x = v {
                if x is UITextView || x is UITextField { return false }
                v = x.superview
            }
            guard let w = window else { return false }
            let p = touch.location(in: w)
            return !keep.contains { $0.contains(p) }
        }

        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    }
}
