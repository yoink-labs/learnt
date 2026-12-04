import Foundation

/// The composer draft for one lesson (web/src/resume.ts DraftKeeper): every change is kept on the phone at once
/// and saved to the host after a typing pause. On reopen the newer copy wins (by the client's own clock), and a
/// newer local copy typed while the Mac was unreachable is sent to the host.
@MainActor
final class DraftKeeper {
    struct Local: Codable, Equatable { var text: String; var at: Int }

    let lessonId: String
    let clientId: String
    private let save: @MainActor (ReadingUpdate) async throws -> Void
    private let defaults: UserDefaults
    private let now: () -> Int
    private let delay: Duration
    private var pending: Local?
    private var timer: Task<Void, Never>?
    private var lastAt = 0
    private(set) var text = ""

    init(
        lessonId: String,
        clientId: String,
        defaults: UserDefaults = .standard,
        delay: Duration = .milliseconds(400),
        now: @escaping () -> Int = { Int(Date().timeIntervalSince1970 * 1000) },
        save: @escaping @MainActor (ReadingUpdate) async throws -> Void
    ) {
        self.lessonId = lessonId
        self.clientId = clientId
        self.defaults = defaults
        self.delay = delay
        self.now = now
        self.save = save
    }

    var key: String { "learnt.draft.\(lessonId)" }

    private func readLocal() -> Local? {
        defaults.data(forKey: key).flatMap { try? JSONDecoder().decode(Local.self, from: $0) }
    }

    private func writeLocal(_ d: Local) {
        defaults.set(try? JSONEncoder().encode(d), forKey: key)
    }

    /// Strictly increasing, so two changes in the same millisecond still order.
    private func stamp() -> Int {
        lastAt = max(now(), lastAt + 1, (readLocal()?.at ?? 0) + 1)
        return lastAt
    }

    /// The draft to show when the lesson opens: the newer of the host's and the phone's copy.
    func restore(host: ReadingState?) -> String {
        let local = readLocal()
        let hostAt = host?.draftAt ?? 0
        if let local, local.at > hostAt {
            text = local.text
            lastAt = max(lastAt, local.at)
            if local.text != (host?.draft ?? "") {
                pending = local
                Task { await flush() }
            }
            return local.text
        }
        lastAt = max(lastAt, hostAt)
        text = host?.draft ?? ""
        if host != nil, local != Local(text: text, at: hostAt) { writeLocal(Local(text: text, at: hostAt)) }
        return text
    }

    func change(_ newText: String) {
        guard newText != text else { return }
        text = newText
        let d = Local(text: newText, at: stamp())
        writeLocal(d)
        pending = d
        timer?.cancel()
        timer = Task { [weak self, delay] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            await self?.flush()
        }
    }

    /// The revision the next send submits (the host clears exactly that draft when the message commits).
    var revision: Int { lastAt }

    /// A send committed: clear the draft only if nothing newer was typed since the submitted revision.
    func sent(at: Int) -> String {
        if lastAt > at { return text }
        text = ""
        timer?.cancel()
        pending = nil
        writeLocal(Local(text: "", at: at))
        return ""
    }

    func flush() async {
        timer?.cancel()
        timer = nil
        guard let d = pending else { return }
        do {
            try await save(ReadingUpdate(clientId: clientId, draft: d.text, draftAt: d.at))
            if pending == d { pending = nil }
        } catch {
            // Mac unreachable: the local copy stays newer and is resent on the next restore.
        }
    }

    var hasPending: Bool { pending != nil }
}
