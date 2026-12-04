import XCTest
@testable import learnt

/// Retry-safe command IDs: the same rules as shared/src/chat.ts Intents.
@MainActor
final class IntentsTests: XCTestCase {
    private func counter() -> () -> String {
        var n = 0
        return { n += 1; return "cmd_\(n)" }
    }

    func testANetworkFailureReusesTheCommandId() async {
        let intents = Intents(ids: CommandIds(make: counter()))
        var seen: [String] = []
        do {
            try await intents.once("send:hi") { id in seen.append(id); throw HostError.network() }
        } catch {}
        _ = try? await intents.once("send:hi") { id in seen.append(id) }
        XCTAssertEqual(seen, ["cmd_1", "cmd_1"])
        // Answered: the next intent with the same key is new.
        _ = try? await intents.once("send:hi") { id in seen.append(id) }
        XCTAssertEqual(seen.last, "cmd_2")
    }

    func testARejectionIsFinal() async {
        let intents = Intents(ids: CommandIds(make: counter()))
        var seen: [String] = []
        _ = try? await intents.once("k") { id in seen.append(id); throw HostError(status: 409, code: "turn_in_progress", message: "busy") }
        _ = try? await intents.once("k") { id in seen.append(id) }
        XCTAssertEqual(seen, ["cmd_1", "cmd_2"])
    }

    func testASecondTapWhileInFlightDoesNothing() async throws {
        let intents = Intents(ids: CommandIds(make: counter()))
        var runs = 0
        let gate = AsyncStream<Void>.makeStream()
        let first = Task { try await intents.once("k") { _ in runs += 1; for await _ in gate.stream { break } } }
        await Task.yield()
        XCTAssertTrue(intents.busy("k"))
        let second = try await intents.once("k") { _ in runs += 1 }
        XCTAssertFalse(second)
        gate.continuation.yield()
        _ = try await first.value
        XCTAssertEqual(runs, 1)
        XCTAssertFalse(intents.busy("k"))
    }

    func testErrorText() {
        XCTAssertEqual(errorText(HostError.network()), "Couldn't reach learnt. Nothing was lost.")
        XCTAssertEqual(errorText(HostError(status: 409, code: "turn_in_progress", message: "A reply is still streaming")), "A reply is still streaming")
    }
}
