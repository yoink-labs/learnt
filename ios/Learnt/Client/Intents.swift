import Foundation

/// One command ID per learner intent ("send this text", "stop turn X", "retry turn X"). A double tap, a resend
/// after a network error or a second tap before the host answered reuses the ID, so the host applies the intent
/// once. Same rules as shared/src/chat.ts CommandIds/Intents.
@MainActor
final class CommandIds {
    private var ids: [String: String] = [:]
    private let make: () -> String

    init(make: @escaping () -> String = newCommandId) { self.make = make }

    func id(for key: String) -> String {
        if let id = ids[key] { return id }
        let id = make()
        ids[key] = id
        return id
    }

    func forget(_ key: String) { ids[key] = nil }
}

@MainActor
final class Intents {
    let ids: CommandIds
    private var inFlight = Set<String>()

    init(ids: CommandIds = CommandIds()) { self.ids = ids }

    func busy(_ key: String) -> Bool { inFlight.contains(key) }

    /// Runs the intent under its stable command ID. Returns false (without running) when it is already in flight.
    /// A rejection (HTTP status ≠ 0) is final, so the next attempt is a new intent with a new ID. A network failure
    /// may have reached the host, so the next attempt reuses the ID and the host applies it once.
    @discardableResult
    func once(_ key: String, _ run: (String) async throws -> Void) async throws -> Bool {
        guard !inFlight.contains(key) else { return false }
        inFlight.insert(key)
        defer { inFlight.remove(key) }
        do {
            try await run(ids.id(for: key))
            ids.forget(key)
            return true
        } catch {
            if (error as? HostError)?.isNetwork != true { ids.forget(key) }
            throw error
        }
    }
}

/// A failed command, in words for the learner.
func errorText(_ error: Error) -> String {
    if let e = error as? HostError {
        if e.isNetwork { return "Couldn't reach learnt. Nothing was lost." }
        return e.message.isEmpty ? "Something went wrong." : e.message
    }
    return error.localizedDescription
}
