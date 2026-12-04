import Foundation

/// A committed, sequenced lesson event (shared/src/host.ts LessonEvent). `payload` is typed for the kinds this
/// client reduces; every other type (canvas, questions, a newer host's additions) decodes as `.other` with its
/// raw result, so the reducer still advances the sequence past it.
struct LessonEvent: Decodable, Sendable {
    var schemaVersion: Int
    var sequence: Int
    var type: String
    var lessonId: String
    var commandId: String?
    var result: JSONValue
    var payload: Payload

    enum Payload: Sendable {
        case lessonCreated(Lesson)
        case messageCommitted(Message)
        case turnStarted(Turn)
        case turnCompleted(Turn, Message)
        case turnInterrupted(Turn, reason: String)
        case turnFailed(Turn, BridgeError)
        case other
    }

    private enum Keys: String, CodingKey { case schemaVersion, sequence, type, lessonId, commandId, result }
    private struct LessonResult: Decodable { var lesson: Lesson }
    private struct MessageResult: Decodable { var message: Message }
    private struct TurnResult: Decodable { var turn: Turn }
    private struct CompletedResult: Decodable { var turn: Turn; var message: Message }
    private struct InterruptedResult: Decodable { var turn: Turn; var reason: String }
    private struct FailedResult: Decodable { var turn: Turn; var error: BridgeError }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        schemaVersion = try c.decode(Int.self, forKey: .schemaVersion)
        sequence = try c.decode(Int.self, forKey: .sequence)
        type = try c.decode(String.self, forKey: .type)
        lessonId = try c.decode(String.self, forKey: .lessonId)
        commandId = try c.decodeIfPresent(String.self, forKey: .commandId)
        result = try c.decode(JSONValue.self, forKey: .result)
        switch type {
        case "lesson.created":
            payload = .lessonCreated(try c.decode(LessonResult.self, forKey: .result).lesson)
        case "message.committed":
            payload = .messageCommitted(try c.decode(MessageResult.self, forKey: .result).message)
        case "turn.started":
            payload = .turnStarted(try c.decode(TurnResult.self, forKey: .result).turn)
        case "turn.completed":
            let r = try c.decode(CompletedResult.self, forKey: .result)
            payload = .turnCompleted(r.turn, r.message)
        case "turn.interrupted":
            let r = try c.decode(InterruptedResult.self, forKey: .result)
            payload = .turnInterrupted(r.turn, reason: r.reason)
        case "turn.failed":
            let r = try c.decode(FailedResult.self, forKey: .result)
            payload = .turnFailed(r.turn, r.error)
        default:
            payload = .other
        }
    }
}

/// Client → host frames on /api/v1/events.
enum ClientFrame: Codable, Equatable, Sendable {
    case subscribe(lessonId: String, afterSequence: Int)
    case unsubscribe(lessonId: String)

    private enum Keys: String, CodingKey { case kind, lessonId, afterSequence }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        let lessonId = try c.decode(String.self, forKey: .lessonId)
        switch try c.decode(String.self, forKey: .kind) {
        case "subscribe": self = .subscribe(lessonId: lessonId, afterSequence: try c.decode(Int.self, forKey: .afterSequence))
        case "unsubscribe": self = .unsubscribe(lessonId: lessonId)
        case let kind: throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "Unknown frame \(kind)")
        }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        switch self {
        case .subscribe(let lessonId, let after):
            try c.encode("subscribe", forKey: .kind)
            try c.encode(lessonId, forKey: .lessonId)
            try c.encode(after, forKey: .afterSequence)
        case .unsubscribe(let lessonId):
            try c.encode("unsubscribe", forKey: .kind)
            try c.encode(lessonId, forKey: .lessonId)
        }
    }
}

/// Transient provisional tutor text: the full text so far, so frames are idempotent.
struct Delta: Codable, Equatable, Sendable {
    var lessonId: String
    var turnId: String
    var index: Int
    var text: String
}

/// Host → client frames.
enum ServerFrame: Decodable, Sendable {
    case event(LessonEvent)
    case delta(Delta)
    case subscribed(lessonId: String, latestSequence: Int)
    case reset(lessonId: String, reason: String)
    case error(code: String, message: String)
    case unknown(String)

    private enum Keys: String, CodingKey { case kind, event, lessonId, latestSequence, reason, code, message }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        let kind = try c.decode(String.self, forKey: .kind)
        switch kind {
        case "event": self = .event(try c.decode(LessonEvent.self, forKey: .event))
        case "delta": self = .delta(try Delta(from: decoder))
        case "subscribed":
            self = .subscribed(lessonId: try c.decode(String.self, forKey: .lessonId), latestSequence: try c.decode(Int.self, forKey: .latestSequence))
        case "reset":
            self = .reset(lessonId: try c.decode(String.self, forKey: .lessonId), reason: try c.decode(String.self, forKey: .reason))
        case "error":
            self = .error(code: try c.decode(String.self, forKey: .code), message: try c.decode(String.self, forKey: .message))
        default:
            self = .unknown(kind)
        }
    }
}
