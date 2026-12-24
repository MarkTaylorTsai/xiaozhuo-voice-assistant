import Foundation
import ImageIO
import UIKit
import UniformTypeIdentifiers

// 把別的 App 交過來的一個東西變成「檔案」「網址」或「文字」。一次只處理一個；檔案直接在磁碟上複製，不讀進記憶體。
enum Intake {
    case file(url: URL, name: String)
    case link(String)
    case text(String)

    struct Failure: LocalizedError { let errorDescription: String? }

    static func read(_ p: NSItemProvider, into dir: URL) async throws -> Intake {
        let ids = p.registeredTypeIdentifiers
        let types = ids.compactMap { id in UTType(id).map { (id, $0) } }
        let isFileURL = types.contains { $0.1.conforms(to: .fileURL) }
        let named = !(p.suggestedName ?? "").isEmpty

        // 一段文字（不是文字檔）
        if !isFileURL, !named, let t = types.first(where: { $0.1.conforms(to: .plainText) || $0.1 == .text }),
           !types.contains(where: { $0.1.conforms(to: .image) || $0.1.conforms(to: .audiovisualContent) }) {
            if let s = try? await string(p, t.0), !s.isEmpty { return .text(s) }
        }
        // 真的有內容的類型：圖片優先挑電腦看得懂的格式
        let data = types.filter { $0.1.conforms(to: .data) && !$0.1.conforms(to: .url) && $0.0 != "com.apple.uikit.image" && $0.1 != .image }
        let best = data.first { [UTType.jpeg, .png, .gif, .webP].contains($0.1) } ?? data.first { $0.1.conforms(to: .image) } ?? data.first { $0.1.conforms(to: .audiovisualContent) } ?? data.first
        if let best, let r = try? await copyFile(p, best.0, best.1, dir) { return r }
        if best == nil, p.canLoadObject(ofClass: UIImage.self), let r = try? await image(p, dir) { return r }     // 直接給 UIImage，沒有檔案
        if isFileURL, let r = try? await loadItem(p, UTType.fileURL.identifier, .data, dir) { return r }
        if let u = types.first(where: { $0.1.conforms(to: .url) && !$0.1.conforms(to: .fileURL) }) { return try await loadItem(p, u.0, u.1, dir) }
        if let best { return try await loadItem(p, best.0, best.1, dir) }
        if let any = ids.first { return try await loadItem(p, any, .data, dir) }
        throw Failure(errorDescription: "這種內容讀不出來")
    }

    private static func string(_ p: NSItemProvider, _ id: String) async throws -> String {
        try await withCheckedThrowingContinuation { k in
            p.loadItem(forTypeIdentifier: id) { v, e in
                if let s = v as? String { k.resume(returning: s) }
                else if let a = v as? NSAttributedString { k.resume(returning: a.string) }
                else if let d = v as? Data, let s = String(data: d, encoding: .utf8) { k.resume(returning: s) }
                else { k.resume(throwing: e ?? Failure(errorDescription: "文字讀不出來")) }
            }
        }
    }

    private static func image(_ p: NSItemProvider, _ dir: URL) async throws -> Intake {
        try await withCheckedThrowingContinuation { k in
            _ = p.loadObject(ofClass: UIImage.self) { v, e in
                k.resume(with: Result {
                    guard let d = (v as? UIImage)?.jpegData(compressionQuality: 0.9) else { throw e ?? Failure(errorDescription: "圖片讀不出來") }
                    return try write(d, name: "圖片.jpg", dir)
                })
            }
        }
    }

    // 系統把檔案準備成一個暫存檔，這個 closure 結束就會被刪掉，所以要在裡面搬走。
    private static func copyFile(_ p: NSItemProvider, _ id: String, _ type: UTType, _ dir: URL) async throws -> Intake {
        try await withCheckedThrowingContinuation { k in
            p.loadFileRepresentation(forTypeIdentifier: id) { u, e in
                guard let u else { k.resume(throwing: e ?? Failure(errorDescription: "檔案讀不出來")); return }
                k.resume(with: Result { try adopt(u, name: name(p, u.lastPathComponent, type), dir) })
            }
        }
    }

    // 舊式的分享：直接給網址、Data、UIImage 或文字
    private static func loadItem(_ p: NSItemProvider, _ id: String, _ type: UTType, _ dir: URL) async throws -> Intake {
        try await withCheckedThrowingContinuation { k in
            p.loadItem(forTypeIdentifier: id) { v, e in
                k.resume(with: Result {
                    switch v {
                    case let u as URL:
                        if !u.isFileURL { return .link(u.absoluteString) }
                        let ok = u.startAccessingSecurityScopedResource()
                        defer { if ok { u.stopAccessingSecurityScopedResource() } }
                        return try adopt(u, name: name(p, u.lastPathComponent, type), dir)
                    case let i as UIImage:
                        guard let d = i.jpegData(compressionQuality: 0.9) else { throw Failure(errorDescription: "圖片讀不出來") }
                        return try write(d, name: name(p, "圖片", .jpeg), dir)
                    case let s as String:
                        return .text(s)
                    case let d as Data:
                        if type.conforms(to: .url), let u = URL(dataRepresentation: d, relativeTo: nil), !u.isFileURL { return .link(u.absoluteString) }
                        return try write(d, name: name(p, "檔案", type), dir)
                    default:
                        throw e ?? Failure(errorDescription: "這種內容讀不出來")
                    }
                })
            }
        }
    }

    private static func name(_ p: NSItemProvider, _ fallback: String, _ type: UTType) -> String {
        let s = p.suggestedName ?? ""
        let ext = (fallback as NSString).pathExtension
        return ShareFormat.withExtension(ShareFormat.cleanName(s.isEmpty ? fallback : s), ext.isEmpty ? type.preferredFilenameExtension : ext)
    }
    private static func adopt(_ u: URL, name: String, _ dir: URL) throws -> Intake {
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: u.path, isDirectory: &isDir) else { throw Failure(errorDescription: "檔案讀不出來") }
        if isDir.boolValue { throw Failure(errorDescription: "這是資料夾，請先壓縮成 zip 再分享") }
        let dest = dir.appendingPathComponent(UUID().uuidString)
        try FileManager.default.copyItem(at: u, to: dest)
        return .file(url: dest, name: name)
    }
    static func write(_ d: Data, name: String, _ dir: URL) throws -> Intake {
        let dest = dir.appendingPathComponent(UUID().uuidString)
        try d.write(to: dest)
        return .file(url: dest, name: name)
    }

    // ── 圖片（用 ImageIO 直接縮著解，不會把整張原圖攤開在記憶體裡） ─────────────
    static func thumbnail(_ u: URL, max: Int) -> CGImage? {
        guard let s = CGImageSourceCreateWithURL(u as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(s, 0, [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                                                         kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: max] as CFDictionary)
    }
    // HEIC 之類電腦看不了的圖：另存成 JPG（長邊最多 3200）。轉不了回傳 nil，就當一般檔案傳原檔。
    static func toJPEG(_ u: URL, _ dir: URL) -> URL? {
        guard let img = thumbnail(u, max: 3200) else { return nil }
        let dest = dir.appendingPathComponent(UUID().uuidString)
        guard let d = CGImageDestinationCreateWithURL(dest as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(d, img, [kCGImageDestinationLossyCompressionQuality: 0.88] as CFDictionary)
        return CGImageDestinationFinalize(d) ? dest : nil
    }
}
