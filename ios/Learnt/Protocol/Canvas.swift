import Foundation

// Codable mirror of shared/src/canvas.ts (canvas objects, revisions, view state).

enum ObjectKind: String, Codable, Sendable, CaseIterable {
    case text, rect, ellipse, arrow, pen, ring, mark, image
}

enum EditAuthor: String, Codable, Sendable {
    case learner, tutor
}

struct PathPoint: Codable, Hashable, Sendable {
    var x: Double
    var y: Double
}

struct Transcription: Codable, Hashable, Sendable {
    var photoRevision: Int
    var line: Int
    var uncertainty: String?
}

/// A committed canvas object. World coordinates: x/y is the top-left corner, width/height the box.
struct CanvasObject: Codable, Hashable, Identifiable, Sendable {
    var id: String
    var lessonId: String
    var kind: ObjectKind
    var x: Double
    var y: Double
    var width: Double
    var height: Double
    var text: String
    var points: [PathPoint]?
    var anchorId: String?
    var fromId: String?
    var toId: String?
    var sourceMessageId: String?
    var assetHash: String?
    var transcription: Transcription?
    var revision: Int
    var deleted: Bool
    var author: EditAuthor
    var createdBy: EditAuthor
    var createdAt: String
    var updatedAt: String

    var geometry: Rect { Rect(x: x, y: y, width: width, height: height) }
    /// Made by the tutor, or last touched by it: drawn with the tutor treatment.
    var tutorAuthored: Bool { createdBy == .tutor || author == .tutor }
}

struct RevisionMeta: Codable, Hashable, Sendable {
    var revision: Int
    var parentRevision: Int?
    var author: EditAuthor
    var turnId: String?
    var gestureId: String?
    var historyAction: String?
    var targetGestureId: String?
}

/// The editable props sent with object.update (and kept as a conflict's draft). Nil fields are left unchanged.
struct ObjectPatch: Codable, Hashable, Sendable {
    var x: Double?
    var y: Double?
    var width: Double?
    var height: Double?
    var text: String?
    var points: [PathPoint]?

    var isEmpty: Bool { self == ObjectPatch() }

    /// Later fields win.
    func merged(with later: ObjectPatch) -> ObjectPatch {
        ObjectPatch(x: later.x ?? x, y: later.y ?? y, width: later.width ?? width, height: later.height ?? height,
                    text: later.text ?? text, points: later.points ?? points)
    }

    func applied(to o: CanvasObject) -> CanvasObject {
        var o = o
        if let x { o.x = x }
        if let y { o.y = y }
        if let width { o.width = width }
        if let height { o.height = height }
        if let text { o.text = text }
        if let points { o.points = points }
        return o
    }
}

/// Pan/zoom: a world point p appears on screen at (p - {x, y}) * zoom.
struct Viewport: Codable, Hashable, Sendable {
    var x: Double
    var y: Double
    var zoom: Double

    static let `default` = Viewport(x: -80, y: -60, zoom: 1)
}

struct ViewState: Codable, Sendable {
    var clientId: String
    var lessonId: String
    var viewport: Viewport
    var selectedObjectId: String?
    var split: Double?
    var updatedAt: String
}

struct SaveViewStateRequest: Encodable, Sendable {
    var viewport: Viewport
    var selectedObjectId: String?
    var split: Double?

    // The host requires every key, null included.
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(viewport, forKey: .viewport)
        try c.encode(selectedObjectId, forKey: .selectedObjectId)
        try c.encode(split, forKey: .split)
    }
    private enum CodingKeys: String, CodingKey { case viewport, selectedObjectId, split }
}

struct ObjectCommandResult: Codable, Sendable {
    var objectId: String
    var revision: Int
    var object: CanvasObject
}

/// An object event's typed result (object.created/updated/deleted/restored).
struct ObjectEventResult: Codable, Sendable {
    var object: CanvasObject
    var revision: RevisionMeta
}

let objectEventTypes: Set<String> = ["object.created", "object.updated", "object.deleted", "object.restored"]

extension LessonEvent {
    /// The object of a canvas object event, or nil for other events.
    var objectResult: ObjectEventResult? {
        guard objectEventTypes.contains(type) else { return nil }
        return try? result.decode(ObjectEventResult.self)
    }
}

enum CanvasLimits {
    static let zoomMin = 0.1
    static let zoomMax = 8.0
    static let worldLimit = 1_000_000.0
    static let labelMax = 2000
}

// MARK: - Object commands

extension LessonCommand {
    static func objectUpdate(commandId: String, objectId: String, expectedRevision: Int, patch: ObjectPatch, gestureId: String? = nil) -> LessonCommand {
        var body: [String: JSONValue] = [
            "kind": .string("object.update"), "objectId": .string(objectId),
            "expectedRevision": .number(Double(expectedRevision)), "patch": (try? JSONValue.from(patch)) ?? .object([:]),
        ]
        if let gestureId { body["gestureId"] = .string(gestureId) }
        return .raw(commandId: commandId, body: body)
    }

    static func objectLabel(commandId: String, objectId: String, expectedRevision: Int, text: String, gestureId: String? = nil) -> LessonCommand {
        var body: [String: JSONValue] = [
            "kind": .string("object.label"), "objectId": .string(objectId),
            "expectedRevision": .number(Double(expectedRevision)), "text": .string(text),
        ]
        if let gestureId { body["gestureId"] = .string(gestureId) }
        return .raw(commandId: commandId, body: body)
    }

    static func objectDelete(commandId: String, objectId: String, expectedRevision: Int, restore: Bool = false) -> LessonCommand {
        .raw(commandId: commandId, body: [
            "kind": .string(restore ? "object.restore" : "object.delete"), "objectId": .string(objectId),
            "expectedRevision": .number(Double(expectedRevision)),
        ])
    }
}

extension JSONValue {
    /// Any Encodable as a JSON value.
    static func from<T: Encodable>(_ v: T) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(v))
    }
}
