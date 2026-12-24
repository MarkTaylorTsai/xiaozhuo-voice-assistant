import Foundation

// 分享內容的整理規則。只用 Foundation，tests/ShareFormatTest.swift 可以單獨跑。
enum ShareFormat {
    static let maxItems = 20                 // 電腦一則訊息最多收 20 個附件
    static let maxFile = 200_000_000         // 單檔上限（跟 Api.maxFile、電腦的 MAX_FILE 一樣）
    static let maxInline = 8000              // 分享的文字超過這個長度就改成 .txt 附件（電腦一則訊息最多 20000 字）
    static let maxNote = 8000

    // 檔名：別的 App 給的，不可信任。只留最後一段，去掉控制字元、會讓副檔名看起來顛倒的方向字元、路徑符號；太長就截短，副檔名留著。
    static func cleanName(_ raw: String, fallback: String = "檔案") -> String {
        let last = raw.replacingOccurrences(of: "\\", with: "/").split(separator: "/", omittingEmptySubsequences: true).last.map(String.init) ?? ""
        let bidi: Set<UInt32> = [0x200E, 0x200F, 0x061C, 0x202A, 0x202B, 0x202C, 0x202D, 0x202E, 0x2066, 0x2067, 0x2068, 0x2069]
        var out = String.UnicodeScalarView()
        for u in last.unicodeScalars {
            if bidi.contains(u.value) { continue }
            if u.value < 0x20 || (0x7F...0x9F).contains(u.value) || u.value == 0x2028 || u.value == 0x2029 { out.append(" "); continue }
            out.append("<>:\"|?*".unicodeScalars.contains(u) ? "_" : u)
        }
        var s = String(out).trimmingCharacters(in: .whitespaces)
        while s.hasPrefix(".") { s.removeFirst() }
        s = s.trimmingCharacters(in: .whitespaces)
        if s.isEmpty { return fallback }
        if s.count > 100 {
            let ext = (s as NSString).pathExtension
            let keep = ext.isEmpty || ext.count > 10 ? "" : "." + ext
            s = String(s.prefix(100 - keep.count)) + keep
        }
        return s
    }

    static func withExtension(_ name: String, _ ext: String?) -> String {
        guard let ext, !ext.isEmpty, (name as NSString).pathExtension.isEmpty else { return name }
        return name + "." + ext
    }

    // 你打的那句話放最前面，分享來的網址、文字放後面並標明，電腦那邊分得出哪些是你說的。
    static func message(note: String, urls: [String], texts: [String]) -> String {
        var parts: [String] = []
        let n = note.trimmingCharacters(in: .whitespacesAndNewlines)
        if !n.isEmpty { parts.append(n) }
        if !urls.isEmpty { parts.append("〔分享的網址〕\n" + urls.joined(separator: "\n")) }
        if !texts.isEmpty { parts.append("〔分享的文字〕\n" + texts.joined(separator: "\n\n")) }
        return parts.joined(separator: "\n\n")
    }

    // 「5 張圖片、1 個檔案」
    static func summary(images: Int, files: Int, hasText: Bool) -> String {
        var p: [String] = []
        if images > 0 { p.append("\(images) 張圖片") }
        if files > 0 { p.append("\(files) 個檔案") }
        if hasText { p.append(p.isEmpty ? "一段文字" : "文字") }
        return p.joined(separator: "、")
    }

    // 電腦能直接看的圖片格式；其他（HEIC 等）要先轉成 JPG。用檔頭判斷，不信副檔名。
    static func imageKind(_ head: Data) -> String? {
        let b = [UInt8](head.prefix(12))
        guard b.count == 12 else { return nil }
        if b[0] == 0xFF, b[1] == 0xD8, b[2] == 0xFF { return "jpg" }
        if Array(b[0..<8]) == [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A] { return "png" }
        if Array(b[0..<4]) == [0x47, 0x49, 0x46, 0x38] { return "gif" }
        if Array(b[0..<4]) == [0x52, 0x49, 0x46, 0x46], Array(b[8..<12]) == [0x57, 0x45, 0x42, 0x50] { return "webp" }
        return nil
    }
}
