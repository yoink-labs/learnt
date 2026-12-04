import Foundation
import Observation
import UIKit

/// Pairing and connection state for the whole app (PRD "Device, settings and recovery flows"): distinguishes
/// not paired, Mac unreachable, pairing revoked or expired, and connected.
@MainActor
@Observable
final class AppModel {
    enum Phase: Equatable {
        case starting
        case unpaired(message: String?)
        case unreachable(message: String)
        case connected
    }

    private(set) var phase: Phase = .starting
    private(set) var paired: PairedHost?
    private(set) var session: SessionInfo?
    private(set) var tutor: TutorInfo?
    /// Bumped when a lesson closes and its draft and reading position are saved, so Home reloads Continue.
    private(set) var homeRefresh = 0
    func lessonClosed() { homeRefresh += 1 }

    /// A pairing link opened while the app was running or launching.
    var pendingLink: PairingLink?

    let clientId: String
    @ObservationIgnored let store: CredentialStore
    @ObservationIgnored var transport: HTTPTransport = URLSessionTransport()

    init(store: CredentialStore = KeychainStore(), clientId: String = phoneClientId()) {
        self.store = store
        self.clientId = clientId
    }

    var api: HostAPI? { paired.map { HostAPI(baseURL: $0.baseURL, token: $0.token, transport: transport) } }

    var demo: Bool { session?.demo ?? false }
    var tutorText: String {
        guard let tutor else { return "" }
        if !tutor.readiness.ready { return "Tutor not ready: \(tutor.readiness.detail ?? "unknown reason")" }
        let label = tutorLabel(demo: demo, readiness: tutor.readiness)
        if !demo, let provider = tutor.readiness.provider { return "Tutor: \(label) · \(provider) on the Mac" }
        return "Tutor: \(label)"
    }

    /// On launch: use the saved pairing, if any, and check it against the host.
    func start() async {
        let args = ProcessInfo.processInfo.arguments
        if args.contains("-learntResetPairing") { store.clear() }
        paired = store.load()
        if paired == nil, let host = argument("-learntPairHost").flatMap(normalizedHostURL), let code = argument("-learntPairCode") {
            // Test and demo hook: pair without typing (UI tests, simulator proof).
            do {
                let pending = try await exchange(host: host, code: code)
                try confirm(pending)
            } catch {
                phase = .unpaired(message: errorText(error))
                return
            }
        }
        await connect()
    }

    private func argument(_ name: String) -> String? {
        let args = ProcessInfo.processInfo.arguments
        guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
        return args[i + 1]
    }

    /// Check the saved credential: connected, revoked (back to pairing) or unreachable (retry).
    func connect() async {
        guard let paired, let api else {
            phase = .unpaired(message: nil)
            return
        }
        do {
            let info = try await api.session()
            if let fp = info.fingerprint, !sameFingerprint(fp, paired.fingerprint) {
                // A different Mac answers at this address: never send it lesson data.
                unpair(message: "The Mac at \(paired.baseURL.host() ?? "this address") isn't the one this phone paired with (its fingerprint changed). Pair again.")
                return
            }
            session = info
            phase = .connected
            tutor = try? await api.tutor()
        } catch let e as HostError where e.status == 401 {
            unpair(message: "This phone's pairing was revoked or has expired. Pair it again from Devices on the Mac.")
        } catch {
            phase = .unreachable(message: "Can't reach the Mac at \(paired.baseURL.host() ?? paired.baseURL.absoluteString). Make sure learnt is running there and this phone is on the same network.")
        }
    }

    func refreshTutor() async {
        tutor = try? await api?.tutor()
    }

    /// Called when a lesson stream or a call reports 401: the device was revoked.
    func revoked() {
        unpair(message: "This phone's pairing was revoked on the Mac. Pair it again to continue.")
    }

    func unpair(message: String? = nil) {
        store.clear()
        paired = nil
        session = nil
        tutor = nil
        phase = .unpaired(message: message)
    }

    // MARK: pairing

    struct PendingPairing: Equatable {
        var host: PairedHost
        /// The fingerprint from the pairing link, already checked; nil when the code was typed.
        var verifiedByLink: Bool
    }

    /// Trade a pairing code for this device's bearer. The credential is kept only after `confirm`.
    func exchange(host: URL, code: String, linkFingerprint: String? = nil) async throws -> PendingPairing {
        let api = HostAPI(baseURL: host, token: nil, transport: transport)
        let response = try await api.pair(code: normalizedPairingCode(code), name: Self.deviceName)
        if let linkFingerprint, !sameFingerprint(linkFingerprint, response.fingerprint) {
            throw HostError(status: 409, code: "fingerprint_mismatch",
                            message: "The Mac that answered doesn't match the pairing link's fingerprint. Nothing was saved.")
        }
        let paired = PairedHost(baseURL: host, token: response.token, deviceId: response.deviceId, fingerprint: response.fingerprint, hostName: response.hostName)
        return PendingPairing(host: paired, verifiedByLink: linkFingerprint != nil)
    }

    func confirm(_ pending: PendingPairing) throws {
        try store.save(pending.host)
        paired = pending.host
    }

    func finishPairing(_ pending: PendingPairing) async {
        do {
            try confirm(pending)
        } catch {
            phase = .unpaired(message: "Couldn't save the pairing on this phone: \(error.localizedDescription)")
            return
        }
        await connect()
    }

    static var deviceName: String {
        let name = UIDevice.current.name
        return String((name.isEmpty ? "iPhone" : name).prefix(64))
    }
}
