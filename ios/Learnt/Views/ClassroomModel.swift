import Foundation
import Observation

/// One open lesson: its feed, composer draft, reading position and the learner's chat intents.
@MainActor
@Observable
final class ClassroomModel {
    let lessonId: String
    let api: HostAPI
    let clientId: String
    let feed: LessonFeed
    let canvas: CanvasModel
    let questions: QuestionsModel

    var draft = "" { didSet { if !restoringDraft, draft != oldValue { keeper.change(draft) } } }
    private(set) var sending = false
    var commandError: String?
    /// The saved reading position to restore once the transcript first renders; nil once applied.
    private(set) var restoreAnchor: TranscriptAnchor?
    private(set) var readingLoaded = false

    @ObservationIgnored let intents = Intents()
    @ObservationIgnored private(set) var keeper: DraftKeeper!
    @ObservationIgnored private var lastSavedAnchor: TranscriptAnchor?
    @ObservationIgnored private var anchorTask: Task<Void, Never>?
    @ObservationIgnored private var restoringDraft = false

    init(lessonId: String, api: HostAPI, clientId: String, feed: LessonFeed? = nil) {
        self.lessonId = lessonId
        self.api = api
        self.clientId = clientId
        let feed = feed ?? LessonFeed(lessonId: lessonId, api: api)
        self.feed = feed
        let canvas = CanvasModel(lessonId: lessonId, api: api, clientId: clientId, feed: feed)
        self.canvas = canvas
        self.questions = QuestionsModel(lessonId: lessonId, api: api, canvas: canvas)
        self.keeper = DraftKeeper(lessonId: lessonId, clientId: clientId) { [api] update in
            try await api.saveReading(lessonId: lessonId, update)
        }
    }

    var state: LessonState? { feed.state }
    var streaming: Bool { state?.activeTurn != nil }

    func open() async {
        feed.start()
        let reading = try? await api.reading(lessonId: lessonId, client: clientId)
        let restored = keeper.restore(host: reading)
        if draft != restored { draftWithoutSaving(restored) }
        restoreAnchor = reading?.anchor ?? TranscriptAnchor(messageId: nil, offset: 0, atEnd: true)
        lastSavedAnchor = reading?.anchor
        readingLoaded = true
        _ = try? await api.saveReading(lessonId: lessonId, ReadingUpdate(clientId: clientId, opened: true))
    }

    private func draftWithoutSaving(_ text: String) {
        // A restored or cleared draft keeps its stored revision; only typing stamps a new one.
        restoringDraft = true
        draft = text
        restoringDraft = false
    }

    func anchorRestored() { restoreAnchor = nil }

    func close() async {
        anchorTask?.cancel()
        await keeper.flush()
        feed.stop()
    }

    /// Save where the learner is reading after a scroll pause (newest write wins on the host).
    func readingMoved(to anchor: TranscriptAnchor) {
        guard readingLoaded, restoreAnchor == nil, anchor != lastSavedAnchor else { return }
        anchorTask?.cancel()
        anchorTask = Task { [api, lessonId, clientId] in
            try? await Task.sleep(for: .milliseconds(600))
            guard !Task.isCancelled else { return }
            let at = Int(Date().timeIntervalSince1970 * 1000)
            if (try? await api.saveReading(lessonId: lessonId, ReadingUpdate(clientId: clientId, anchor: .some(anchor), anchorAt: at))) != nil {
                self.lastSavedAnchor = anchor
            }
        }
    }

    // MARK: intents

    func send() async {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !sending, !streaming else { return }
        sending = true
        commandError = nil
        defer { sending = false }
        let revision = keeper.revision
        do {
            try await intents.once("send:\(revision):\(text)") { id in
                _ = try await api.command(lessonId: lessonId, .sendMessage(.init(commandId: id, text: text, clientId: clientId, draftAt: revision)), result: SendMessageResult.self)
            }
            let remaining = keeper.sent(at: revision)
            if remaining != draft { draftWithoutSaving(remaining) }
        } catch {
            commandError = errorText(error)
        }
    }

    func stop() async {
        guard let turn = state?.activeTurn else { return }
        await run("stop:\(turn.id)") { id in .cancelTurn(commandId: id, turnId: turn.id) }
    }

    func retry(_ turn: Turn) async {
        await run("retry:\(turn.id)") { id in .retryTurn(commandId: id, turnId: turn.id) }
    }

    private func run(_ key: String, _ make: @escaping (String) -> LessonCommand) async {
        commandError = nil
        do {
            try await intents.once(key) { id in _ = try await api.command(lessonId: lessonId, make(id)) }
        } catch {
            commandError = errorText(error)
        }
    }
}
