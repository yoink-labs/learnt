import Foundation
import Security

/// What the phone keeps after pairing (S25): the host it paired with, its per-device bearer and the host
/// fingerprint it pinned. Stored in the Keychain (this device only, after first unlock).
struct PairedHost: Codable, Equatable, Sendable {
    var baseURL: URL
    var token: String
    var deviceId: String
    var fingerprint: String
    var hostName: String?
}

protocol CredentialStore: Sendable {
    func load() -> PairedHost?
    func save(_ host: PairedHost) throws
    func clear()
}

struct KeychainStore: CredentialStore {
    var service = "dev.learnt.ios.host"
    var account = "paired-host"

    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
    }

    func load() -> PairedHost? {
        var q = query
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return try? JSONDecoder().decode(PairedHost.self, from: data)
    }

    func save(_ host: PairedHost) throws {
        let data = try JSONEncoder().encode(host)
        SecItemDelete(query as CFDictionary)
        var q = query
        q[kSecValueData as String] = data
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(q as CFDictionary, nil)
        guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
    }

    func clear() { SecItemDelete(query as CFDictionary) }
}

/// A pairing link from the Mac: `learnt://pair?host=<url>&code=<code>&fp=<fingerprint>`.
struct PairingLink: Equatable {
    var host: URL?
    var code: String
    var fingerprint: String?

    init(host: URL?, code: String, fingerprint: String?) {
        self.host = host
        self.code = code
        self.fingerprint = fingerprint
    }

    init?(url: URL) {
        guard url.scheme == "learnt", url.host() == "pair",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
              let code = items.first(where: { $0.name == "code" })?.value, !code.isEmpty
        else { return nil }
        self.code = code
        self.host = items.first(where: { $0.name == "host" })?.value.flatMap(normalizedHostURL)
        self.fingerprint = items.first(where: { $0.name == "fp" })?.value
    }
}

/// "192.168.1.5:8765", "http://mac.local:8765/" → a base URL without a trailing slash; nil when unusable.
func normalizedHostURL(_ raw: String) -> URL? {
    var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if s.isEmpty { return nil }
    if !s.contains("://") { s = "http://" + s }
    while s.hasSuffix("/") { s.removeLast() }
    guard let url = URL(string: s), let scheme = url.scheme, ["http", "https"].contains(scheme), url.host() != nil,
          url.path().isEmpty || url.path() == "/"
    else { return nil }
    return url
}

/// Codes look like "K7QM-2D9X"; accept any case, spaces or dashes, as the host does.
func normalizedPairingCode(_ raw: String) -> String {
    raw.uppercased().filter { $0.isLetter || $0.isNumber }
}

/// Fingerprints compare without separators or case.
func sameFingerprint(_ a: String, _ b: String) -> Bool {
    let n = { (s: String) in s.uppercased().filter { $0.isLetter || $0.isNumber } }
    return !n(a).isEmpty && n(a) == n(b)
}

/// This phone's client ID for per-client view state (drafts, reading position, viewport).
func phoneClientId(_ defaults: UserDefaults = .standard) -> String {
    let key = "learnt.clientId"
    if let id = defaults.string(forKey: key), id.range(of: "^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$", options: .regularExpression) != nil {
        return id
    }
    let id = "ios_" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    defaults.set(id, forKey: key)
    return id
}
