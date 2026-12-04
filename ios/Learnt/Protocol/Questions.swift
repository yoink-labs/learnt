import Foundation

// Codable mirror of shared/src/questions.ts (S10/S11/S12): questions, attempts, learner evidence.

enum SkillStatus: String, Codable, Sendable {
    case unknown, difficulty, with_help, independent

    var label: String {
        switch self {
        case .unknown: "Not tested yet"
        case .difficulty: "Not yet"
        case .with_help: "With help"
        case .independent: "On your own"
        }
    }
}

struct QuestionSkill: Codable, Hashable, Sendable { var id: String; var label: String }

struct Question: Codable, Hashable, Identifiable, Sendable {
    struct Criteria: Codable, Hashable, Sendable {
        var kind: String
        var ringIds: [String]?
        var tolerance: Double?
        var value: Double?
        var unit: String?
    }
    struct Target: Codable, Hashable, Sendable { var observationId: String; var step: String; var freshFor: String? }

    var id: String
    var lessonId: String
    var version: Int
    var kind: String
    var prompt: String
    var criteria: Criteria
    var author: String
    var turnId: String?
    var createdAt: String
    var skill: QuestionSkill
    var hintCount: Int
    var topic: String?
    var target: Target?

    var isDiagram: Bool { kind == "diagram_selection" }
    var isNumeric: Bool { kind == "numeric" }
}

/// A grade: ring answers ("correct" | "partial" | "incorrect" with expected points) or numeric answers.
struct AnswerResult: Codable, Hashable, Sendable {
    var kind: String?
    var status: String
    var correct: Bool
    var feedback: String
    var expected: [PathPoint]?
    var marks: [Bool]?
    var found: Int?
    var extra: Int?
    var given: String?
    var value: Double?
}

struct SelectedPosition: Codable, Hashable, Sendable { var objectId: String; var revision: Int; var x: Double; var y: Double }

struct Attempt: Codable, Hashable, Identifiable, Sendable {
    var id: String
    var lessonId: String
    var questionId: String
    var questionVersion: Int
    var number: Int
    var selected: [SelectedPosition]
    var canvasSequence: Int
    var objectRevisions: [String: Int]
    var assistance: [JSONValue]
    var result: AnswerResult
    var answer: String?
    var submittedAt: String
    var revisionOf: String?
    var sequence: Int
}

struct Evidence: Codable, Hashable, Identifiable, Sendable {
    var id: String
    var questionId: String
    var questionVersion: Int
    var kind: String
    var author: String
    var sequence: Int
    var createdAt: String
    var text: String?
    var level: Int?
    var reason: String?
    var attemptId: String?
    var interpretation: SkillStatus?
}

struct StatusBasis: Codable, Hashable, Sendable { var status: SkillStatus; var attemptId: String?; var correctionId: String? }

struct QuestionDraft: Codable, Hashable, Sendable { var questionId: String; var text: String; var updatedAt: String }

struct QuestionState: Codable, Hashable, Identifiable, Sendable {
    var question: Question
    var attempts: [Attempt]
    var evidence: [Evidence]
    var status: StatusBasis
    var draft: QuestionDraft?
    var id: String { question.id }

    /// Open: not skipped and not yet answered correctly.
    var isOpen: Bool {
        !evidence.contains { $0.kind == "skip" } && !(attempts.last?.result.correct ?? false)
    }
    var hintsSeen: [Evidence] { evidence.filter { $0.kind == "hint" }.sorted { ($0.level ?? 0) < ($1.level ?? 0) } }
    var reveal: Evidence? { evidence.last { $0.kind == "reveal" } }
}

struct LessonQuestions: Codable, Sendable { var lessonId: String; var questions: [QuestionState] }

struct SubmitAnswerResult: Codable, Sendable { var attempt: Attempt }
struct RecordEvidenceResult: Codable, Sendable { var evidence: Evidence }
struct CanvasAtSequence: Codable, Sendable { var sequence: Int; var objects: [CanvasObject] }

let questionEventTypes: Set<String> = ["question.opened", "attempt.submitted", "evidence.recorded"]

extension LessonCommand {
    static func submitAnswer(commandId: String, questionId: String, version: Int, markIds: [String]? = nil,
                             answer: String? = nil, expectedRevisions: [String: Int]? = nil) -> LessonCommand {
        var body: [String: JSONValue] = [
            "kind": .string("question.submit"), "questionId": .string(questionId), "questionVersion": .number(Double(version)),
        ]
        if let markIds { body["markIds"] = .array(markIds.map(JSONValue.string)) }
        if let answer { body["answer"] = .string(answer) }
        if let expectedRevisions { body["expectedRevisions"] = .object(expectedRevisions.mapValues { .number(Double($0)) }) }
        return .raw(commandId: commandId, body: body)
    }

    /// question.record: "hint", "reveal", "skip" (and the text kinds).
    static func recordEvidence(commandId: String, questionId: String, version: Int, kind: String, text: String? = nil) -> LessonCommand {
        var evidence: [String: JSONValue] = ["kind": .string(kind)]
        if let text { evidence["text"] = .string(text) }
        return .raw(commandId: commandId, body: [
            "kind": .string("question.record"), "questionId": .string(questionId),
            "questionVersion": .number(Double(version)), "evidence": .object(evidence),
        ])
    }

    static func createObject(commandId: String, objectId: String, kind: ObjectKind, box: Rect, text: String = "", gestureId: String? = nil) -> LessonCommand {
        var body: [String: JSONValue] = [
            "kind": .string("object.create"), "objectId": .string(objectId),
            "object": .object([
                "kind": .string(kind.rawValue), "x": .number(box.x), "y": .number(box.y),
                "width": .number(box.width), "height": .number(box.height), "text": .string(text),
            ]),
        ]
        if let gestureId { body["gestureId"] = .string(gestureId) }
        return .raw(commandId: commandId, body: body)
    }
}
