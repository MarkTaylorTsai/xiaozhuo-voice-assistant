import Foundation

// App 和分享延伸功能（XiaoZhuoShare）共用：簽章、送請求。App 自己用的其他 API 在 XiaoZhuo/Api.swift。

struct ApiError: LocalizedError {
    let message: String
    var status = 0
    var got: Int?                  // 上傳段落對不上時，電腦說它已經收到多少
    var errorDescription: String? { message }
}

// 跟一台電腦講話。每個請求都用這支手機的金鑰簽章（方法、路徑、時間、一次性編號、內容的雜湊）。
struct Api {
    static let chunk = 8_000_000
    static let maxFile = 200_000_000
    let base: String
    let deviceId: String
    let keyTag: String

    private static let unreserved = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
    static func enc(_ s: String) -> String { s.addingPercentEncoding(withAllowedCharacters: unreserved) ?? "" }

    func auth(_ method: String, _ path: String, _ body: Data) throws -> String {
        let ts = String(Int64(Date().timeIntervalSince1970 * 1000))
        let nonce = UUID().uuidString
        let text = [method, path, ts, nonce, body.sha256hex].joined(separator: "\n")
        let sig = try KeyStore.sign(tag: keyTag, Data(text.utf8))
        return "\(deviceId).\(ts).\(nonce).\(sig.base64url)"
    }

    private struct ErrBody: Decodable { let error: String; let got: Int? }

    static func check(_ data: Data, _ resp: URLResponse) throws {
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard code == 200 else {
            let e = try? JSONDecoder().decode(ErrBody.self, from: data)
            throw ApiError(message: e?.error ?? (code == 0 ? "連不上" : "電腦回了 HTTP \(code)"), status: code, got: e?.got)
        }
    }

    @discardableResult
    func request(_ method: String, _ path: String, body: Data? = nil, json: Bool = true, timeout: TimeInterval = 60) async throws -> Data {
        guard let url = URL(string: base + path) else { throw ApiError(message: "網址不對") }
        var r = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        r.httpMethod = method
        let b = body ?? Data()
        if method != "GET" { r.httpBody = b }
        if json, body != nil { r.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        r.setValue(try auth(method, path, b), forHTTPHeaderField: "XiaoZhuo-Auth")
        let (d, resp) = try await URLSession.shared.data(for: r)
        try Api.check(d, resp)
        return d
    }
}
