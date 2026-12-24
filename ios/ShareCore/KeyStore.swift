import CryptoKit
import Foundation
import Security

// 每台電腦一把 P-256 金鑰。真機放在 Secure Enclave（私鑰拿不出來，只能在這支手機上簽章）；模擬器沒有 Secure Enclave，改用一般金鑰。
// Keychain 裡存的是金鑰的資料（Secure Enclave 的是加密過、只有這支手機解得開的封包），只限這支手機、開機解鎖後才能用。
enum KeyStore {
    struct Failure: LocalizedError { let errorDescription: String? }
    private static let service = "com.example.xiaozhuo.keys"

    // 產生新金鑰，回傳公鑰（X9.63 未壓縮格式，給電腦驗章用）。
    static func create(tag: String) throws -> Data {
        let blob: Data, pub: Data
        if SecureEnclave.isAvailable {
            let k = try SecureEnclave.P256.Signing.PrivateKey()
            blob = Data([1]) + k.dataRepresentation
            pub = k.publicKey.x963Representation
        } else {
            let k = P256.Signing.PrivateKey()
            blob = Data([0]) + k.rawRepresentation
            pub = k.publicKey.x963Representation
        }
        try save(tag: tag, blob)
        return pub
    }

    // 簽章（DER 格式，電腦那邊用 Node 的 crypto.verify 驗）。
    static func sign(tag: String, _ data: Data) throws -> Data {
        guard let blob = load(tag: tag), let kind = blob.first else { throw Failure(errorDescription: "找不到這台電腦的金鑰，請重新配對。") }
        let rest = Data(blob.dropFirst())
        if kind == 1 {
            let k = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: rest)
            return try k.signature(for: data).derRepresentation
        }
        let k = try P256.Signing.PrivateKey(rawRepresentation: rest)
        return try k.signature(for: data).derRepresentation
    }

    static func delete(tag: String) {
        SecItemDelete([kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: tag] as CFDictionary)
    }

    private static func save(tag: String, _ data: Data) throws {
        delete(tag: tag)
        let q: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: tag,
                                  kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, kSecValueData: data]
        let s = SecItemAdd(q as CFDictionary, nil)
        guard s == errSecSuccess else { throw Failure(errorDescription: "金鑰存不進 Keychain（\(s)）") }
        share(tag: tag)
    }

    // 分享延伸功能也要能簽章：把同一份金鑰封包多放一份在 App Group 的 Keychain 群組（只有這個 App 和它的延伸功能讀得到）。
    // 原本那份留著不動，更新前配對過的不用重新配對。App 每次啟動都會叫，已經有了就什麼都不做。
    @discardableResult static func share(tag: String) -> Bool {
        let base: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: tag, kSecAttrAccessGroup: SharedStore.group]
        if SecItemCopyMatching(base as CFDictionary, nil) == errSecSuccess { return true }
        guard let data = load(tag: tag) else { return false }
        var q = base
        q[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        q[kSecValueData] = data
        return SecItemAdd(q as CFDictionary, nil) == errSecSuccess
    }

    private static func load(tag: String) -> Data? {
        let q: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: tag, kSecReturnData: true, kSecMatchLimit: kSecMatchLimitOne]
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess else { return nil }
        return out as? Data
    }
}

extension Data {
    var base64url: String { base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "") }
    var sha256hex: String { SHA256.hash(data: self).map { String(format: "%02x", $0) }.joined() }
}
