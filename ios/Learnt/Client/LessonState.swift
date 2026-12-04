import Foundation

/// Snapshot + ordered events + transient deltas → view state. Same rules as shared/src/reconcile.ts:
/// already-applied sequences are ignored, a gap asks for a snapshot reload, a delta only applies to a
/// still-streaming turn and only when newer, and the committed message replaces its streaming preview.
struct LessonState: Equatable, Sendable {
    struct Provisional: Equatable, Sendable {
        var turnId: String
        var index: Int
        var text: String
    }

    var lessonId: String
    var title: String
    /// Last applied committed sequence.
    var sequence: Int
    /// Turns in commit order (snapshot and replay both insert in that order).
    var turnOrder: [String] = []
    var turns: [String: Turn] = [:]
    var messages: [Message] = []
    var provisional: [String: Provisional] = [:]
    /// An event gap or host reset: reload the snapshot, then resubscribe.
    var needsSnapshot = false
    /// Events of kinds this reducer does not model, kept in order for the canvas and question layers.
    var otherEvents: [LessonEvent] = []

    static func == (a: LessonState, b: LessonState) -> Bool {
        a.lessonId == b.lessonId && a.title == b.title && a.sequence == b.sequence && a.turnOrder == b.turnOrder
            && a.turns == b.turns && a.messages == b.messages && a.provisional == b.provisional && a.needsSnapshot == b.needsSnapshot
            && a.otherEvents.map(\.sequence) == b.otherEvents.map(\.sequence)
    }

    init(lessonId: String, title: String, sequence: Int) {
        self.lessonId = lessonId
        self.title = title
        self.sequence = sequence
    }

    init(snapshot: LessonSnapshot) {
        self.init(lessonId: snapshot.lesson.id, title: snapshot.lesson.title, sequence: snapshot.latestSequence)
        for turn in snapshot.turns { putTurn(turn) }
        messages = snapshot.messages
    }

    private mutating func putTurn(_ turn: Turn) {
        if turns[turn.id] == nil { turnOrder.append(turn.id) }
        turns[turn.id] = turn
    }

    private mutating func upsert(_ message: Message) {
        if let i = messages.firstIndex(where: { $0.id == message.id }) { messages[i] = message } else { messages.append(message) }
    }

    private mutating func settle(_ turn: Turn) {
        provisional[turn.id] = nil
        putTurn(turn)
    }

    // MARK: reducer

    /// Apply one committed event. Returns false when nothing changed.
    @discardableResult
    mutating func apply(_ event: LessonEvent) -> Bool {
        guard event.lessonId == lessonId, event.sequence > sequence else { return false }
        guard event.sequence == sequence + 1 else {
            needsSnapshot = true
            return true
        }
        sequence = event.sequence
        switch event.payload {
        case .lessonCreated(let lesson): title = lesson.title
        case .messageCommitted(let message): upsert(message)
        case .turnStarted(let turn): putTurn(turn)
        case .turnCompleted(let turn, let message):
            settle(turn)
            upsert(message)
        case .turnInterrupted(var turn, let reason):
            turn.reason = reason
            settle(turn)
        case .turnFailed(var turn, let error):
            turn.error = error
            settle(turn)
        case .other:
            otherEvents.append(event)
        }
        return true
    }

    @discardableResult
    mutating func apply(_ delta: Delta) -> Bool {
        guard delta.lessonId == lessonId else { return false }
        if let turn = turns[delta.turnId], turn.status != .streaming { return false }
        if let current = provisional[delta.turnId], current.index >= delta.index { return false }
        provisional[delta.turnId] = Provisional(turnId: delta.turnId, index: delta.index, text: delta.text)
        return true
    }

    @discardableResult
    mutating func apply(_ frame: ServerFrame) -> Bool {
        switch frame {
        case .event(let e): return apply(e)
        case .delta(let d): return apply(d)
        case .reset(let lessonId, _):
            guard lessonId == self.lessonId else { return false }
            needsSnapshot = true
            return true
        default: return false
        }
    }

    // MARK: selectors

    enum TimelineItem: Equatable, Identifiable, Sendable {
        case message(Message)
        case provisional(turnId: String, text: String)
        case status(Turn)

        var id: String {
            switch self {
            case .message(let m): "m:\(m.id)"
            case .provisional(let t, _): "p:\(t)"
            case .status(let t): "s:\(t.id)"
            }
        }
    }

    var orderedTurns: [Turn] { turnOrder.compactMap { turns[$0] } }

    /// The latest turn answering a learner message (a retry supersedes an interrupted or failed one).
    func latestTurn(for message: Message) -> Turn? {
        orderedTurns.last { $0.learnerMessageId == message.id || $0.id == message.turnId }
    }

    var timeline: [TimelineItem] {
        var items: [TimelineItem] = []
        let tutorTurns = Set(messages.filter { $0.author == .tutor }.map(\.turnId))
        for message in messages {
            items.append(.message(message))
            guard message.author == .learner, let turn = latestTurn(for: message), !tutorTurns.contains(turn.id) else { continue }
            switch turn.status {
            case .streaming: items.append(.provisional(turnId: turn.id, text: provisional[turn.id]?.text ?? ""))
            case .interrupted, .failed: items.append(.status(turn))
            case .completed: break
            }
        }
        return items
    }

    var activeTurn: Turn? { orderedTurns.first { $0.status == .streaming } }

    /// The lesson's latest turn when it can be retried.
    var retryableTurn: Turn? {
        guard let latest = orderedTurns.last, latest.status == .interrupted || latest.status == .failed else { return nil }
        return latest
    }
}

/// One lesson's snapshot + event stream without a socket, so reconnect rules are testable (shared/src/lessonSync.ts).
struct LessonSync: Sendable {
    let lessonId: String
    private(set) var state: LessonState?

    init(lessonId: String) { self.lessonId = lessonId }

    /// Start (or restart) from a consistent snapshot, keeping a preview whose turn is still streaming.
    @discardableResult
    mutating func load(_ snapshot: LessonSnapshot) -> LessonState {
        var next = LessonState(snapshot: snapshot)
        if let current = state {
            for (turnId, p) in current.provisional where next.turns[turnId]?.status == .streaming {
                next.provisional[turnId] = p
            }
        }
        state = next
        return next
    }

    var subscribeFrame: ClientFrame { .subscribe(lessonId: lessonId, afterSequence: state?.sequence ?? 0) }

    /// Apply a host frame. `reload`: fetch the snapshot again, then resubscribe.
    mutating func receive(_ frame: ServerFrame) -> (changed: Bool, reload: Bool) {
        guard var s = state else { return (false, false) }
        let changed = s.apply(frame)
        state = s
        return (changed, s.needsSnapshot)
    }
}
