import Foundation

// 待驗收摘要的排版（不碰畫面，單獨可以測：tests/SummaryLayoutTest.swift）。
// 伺服器送來的摘要已經分好段：空一行 = 不同主題，換行 = 下一點。
// 這裡把文字切成「段落 → 行」，編號（1. 2.）、・、→ 開頭的行拆出記號，畫面上做成凸排（記號在左、文字對齊）。
// 舊版伺服器的摘要可能還是一整段：一行裡夾著從 1 開始連號的「1. 2. 3.」就在編號前斷開（跟伺服器的規則一樣）。
enum SummaryLayout {
    struct Line: Equatable {
        var marker: String      // 「1.」「・」「→」，沒有就是空字串
        var text: String
    }
    typealias Paragraph = [Line]

    static func paragraphs(_ raw: String) -> [Paragraph] {
        let s = raw.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        var out: [Paragraph] = []
        var cur: Paragraph = []
        for l in s.components(separatedBy: "\n") {
            let t = l.trimmingCharacters(in: .whitespaces)
            if t.isEmpty {
                if !cur.isEmpty { out.append(cur); cur = [] }
                continue
            }
            for piece in splitNumbered(t) { cur.append(line(piece)) }
        }
        if !cur.isEmpty { out.append(cur) }
        return out
    }

    // 列表上的預覽：保留換行，但空行併掉，省空間
    static func preview(_ raw: String) -> String {
        paragraphs(raw).flatMap { $0 }.map { $0.marker.isEmpty ? $0.text : "\($0.marker) \($0.text)" }.joined(separator: "\n")
    }

    // 一行開頭的記號
    static func line(_ t: String) -> Line {
        if let r = t.range(of: #"^\d{1,2}[.．、)）](?![\d.．])\s*"#, options: .regularExpression) {
            let m = t[r].trimmingCharacters(in: .whitespaces)
            let rest = String(t[r.upperBound...])
            if !rest.isEmpty { return Line(marker: m, text: rest) }
        }
        for m in ["・", "→", "•"] where t.hasPrefix(m) {
            let rest = t.dropFirst(m.count).trimmingCharacters(in: .whitespaces)
            if !rest.isEmpty { return Line(marker: m == "•" ? "・" : m, text: rest) }
        }
        return Line(marker: "", text: t)
    }

    // 一行裡從 1 開始連號的編號（至少兩個）：在每個編號前斷開
    static func splitNumbered(_ t: String) -> [String] {
        let pattern = #"(?<=^|[\s。！？!?；;：:，,）)」』】])(\d{1,2})[.．、)）](?![\d.．])"#
        guard let re = try? NSRegularExpression(pattern: pattern) else { return [t] }
        let ns = t as NSString
        var cuts: [Int] = []
        var want = 1
        for m in re.matches(in: t, range: NSRange(location: 0, length: ns.length)) {
            if Int(ns.substring(with: m.range(at: 1))) == want { cuts.append(m.range.location); want += 1 }
        }
        guard cuts.count >= 2 else { return [t] }
        var out: [String] = []
        var from = 0
        for c in cuts {
            if c > from { out.append(ns.substring(with: NSRange(location: from, length: c - from))) }
            from = c
        }
        out.append(ns.substring(from: from))
        return out.map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }
}
