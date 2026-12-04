import Foundation

// Codable mirror of shared/src/host.ts (schema version 1), checked against shared/fixtures/protocol.json
// by LearntTests. The host validates strictly (an unknown field is rejected), so commands encode only
// the fields they set: synthesized Encodable skips nil optionals.

let schemaVersion = 1
let apiPrefix = "/api/v1"

// MARK: - Records

enum TurnStatus: String, Codable, Sendable {
    case streaming, completed, interrupted, failed
}

enum MessageAuthor: String, Codable, Sendable {
    case learner, tutor
}

struct Lesson: Codable, Hashable, Identifiable, Sendable {
    var id: String
    var title: String
    var createdAt: String
    var updatedAt: String
    var latestSequence: Int
}

/// What the learner can do about a tutor error (shared/src/tutor.ts RecoveryAction).
enum RecoveryAction: String, Codable, Sendable {
    case retry, choose_model, sign_in, install, wait_for_turn, none
}

struct BridgeError: Codable, Hashable, Sendable {
    var code: String
    var message: String
    var recoverable: Bool
    var recovery: RecoveryAction?
}

struct Turn: Codable, Hashable, Identifiable, Sendable {
    var id: String
    var lessonId: String
    var status: TurnStatus
    var learnerMessageId: String
    var adapter: String
    var model: String?
    var createdAt: String
    var completedAt: String?
    var reason: String?
    var error: BridgeError?
}

/// A message's attached canvas selection (shared/src/discussion.ts); kept as JSON until the canvas phase models it.
struct Message: Codable, Hashable, Identifiable, Sendable {
    var id: String
    var lessonId: String
    var turnId: String
    var author: MessageAuthor
    var text: String
    var purpose: String?
    var selection: JSONValue?
    var createdAt: String
}

struct LessonSnapshot: Codable, Sendable {
    var schemaVersion: Int
    var lesson: Lesson
    var latestSequence: Int
    var turns: [Turn]
    var messages: [Message]
    /// Live canvas objects at latestSequence.
    var objects: [JSONValue]
}

// MARK: - Commands

/// A lesson command (POST /api/v1/lessons/{id}/commands). Each case encodes exactly the host's shape.
enum LessonCommand: Encodable, Sendable, Equatable {
    case sendMessage(SendMessage)
    case cancelTurn(commandId: String, turnId: String)
    case retryTurn(commandId: String, turnId: String)
    /// Any other command, already in wire form (canvas and question commands).
    case raw(commandId: String, body: [String: JSONValue])

    struct SendMessage: Codable, Sendable, Equatable {
        var commandId: String
        var kind = "message.send"
        var text: String
        var purpose: String?
        var clientId: String?
        var draftAt: Int?
        var selection: JSONValue?
    }

    var commandId: String {
        switch self {
        case .sendMessage(let m): m.commandId
        case .cancelTurn(let id, _), .retryTurn(let id, _), .raw(let id, _): id
        }
    }

    private enum Keys: String, CodingKey { case commandId, kind, turnId }

    func encode(to encoder: Encoder) throws {
        switch self {
        case .sendMessage(let m):
            try m.encode(to: encoder)
        case .cancelTurn(let id, let turn), .retryTurn(let id, let turn):
            var c = encoder.container(keyedBy: Keys.self)
            try c.encode(id, forKey: .commandId)
            if case .cancelTurn = self { try c.encode("turn.cancel", forKey: .kind) } else { try c.encode("turn.retry", forKey: .kind) }
            try c.encode(turn, forKey: .turnId)
        case .raw(let id, var body):
            body["commandId"] = .string(id)
            try JSONValue.object(body).encode(to: encoder)
        }
    }
}

struct CreateLessonRequest: Codable, Sendable {
    var commandId: String
    var title: String
}

struct CommandReceipt<R: Decodable & Sendable>: Decodable, Sendable {
    var commandId: String
    var lessonId: String
    var sequence: Int
    var result: R
}

struct SendMessageResult: Codable, Sendable {
    var turnId: String
    var messageId: String
}

struct CreateLessonResult: Codable, Sendable {
    var lesson: Lesson
}

struct APIErrorBody: Codable, Sendable {
    struct Detail: Codable, Sendable {
        var code: String
        var message: String
        var current: JSONValue?
    }
    var error: Detail
}

// MARK: - Session, tutor, reading

struct SessionInfo: Codable, Sendable {
    var authenticated: Bool
    var schemaVersion: Int
    var adapter: String
    var demo: Bool
    /// Host identity the phone pinned when it paired (absent on older hosts).
    var fingerprint: String?
    var client: String?
}

struct Readiness: Codable, Sendable {
    struct Model: Codable, Sendable { var id: String; var label: String }
    var ready: Bool
    var adapter: String
    var provider: String?
    var detail: String?
    var model: Model?
}

struct TutorInfo: Codable, Sendable {
    struct Model: Codable, Sendable, Identifiable { var id: String; var label: String; var provider: String; var demo: Bool }
    var adapter: String
    var readiness: Readiness
    var models: [Model]
}

struct TranscriptAnchor: Codable, Hashable, Sendable {
    var messageId: String?
    var offset: Int
    var atEnd: Bool

    // `messageId: null` must be sent explicitly: the host requires the key.
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(messageId, forKey: .messageId)
        try c.encode(offset, forKey: .offset)
        try c.encode(atEnd, forKey: .atEnd)
    }
}

struct ReadingState: Codable, Sendable {
    var lessonId: String
    var clientId: String
    var draft: String
    var draftAt: Int
    var anchor: TranscriptAnchor?
    var anchorAt: Int
    var openedAt: String?
    var anchorFromOtherClient: Bool
}

struct ReadingUpdate: Encodable, Sendable {
    var clientId: String
    var draft: String?
    var draftAt: Int?
    /// Double optional: `.some(nil)` sends `"anchor": null`.
    var anchor: TranscriptAnchor??
    var anchorAt: Int?
    var opened: Bool?

    private enum Keys: String, CodingKey { case clientId, draft, draftAt, anchor, anchorAt, opened }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        try c.encode(clientId, forKey: .clientId)
        try c.encodeIfPresent(draft, forKey: .draft)
        try c.encodeIfPresent(draftAt, forKey: .draftAt)
        if let anchor { try c.encode(anchor, forKey: .anchor) }
        try c.encodeIfPresent(anchorAt, forKey: .anchorAt)
        try c.encodeIfPresent(opened, forKey: .opened)
    }
}

struct ContinuePreview: Codable, Sendable {
    var lesson: Lesson?
    var lastLearner: Message?
    var lastTutor: Message?
    var lastTurnStatus: TurnStatus?
    var lastActivityAt: String?
    var draft: String
}

// MARK: - Pairing (S25)

struct PairRequest: Codable, Sendable {
    var code: String
    var name: String
}

struct PairResponse: Codable, Sendable {
    var token: String
    var deviceId: String
    var hostId: String?
    var fingerprint: String
    var hostName: String?
}
