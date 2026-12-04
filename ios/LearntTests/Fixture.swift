import Foundation
import XCTest
@testable import learnt

/// shared/fixtures/protocol.json, bundled into the test target (see project.yml).
enum Fixture {
    static let data: Data = {
        let bundle = Bundle(for: Marker.self)
        let url = bundle.url(forResource: "protocol", withExtension: "json")!
        return try! Data(contentsOf: url)
    }()

    static let json: JSONValue = try! JSONDecoder().decode(JSONValue.self, from: data)

    static func items(_ path: String...) -> [JSONValue] {
        var v: JSONValue? = json
        for p in path { v = v?[p] }
        guard case .array(let a)? = v else { fatalError("no array at \(path)") }
        return a
    }

    static func value(_ path: String...) -> JSONValue {
        var v: JSONValue? = json
        for p in path { v = v?[p] }
        return v!
    }

    static func decode<T: Decodable>(_ type: T.Type, _ v: JSONValue) throws -> T { try v.decode(T.self) }

    /// Canonical JSON for comparing an encoded model against the fixture regardless of key order.
    static func canonical<T: Encodable>(_ value: T) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(value))
    }

    private final class Marker {}
}

extension LessonSnapshot {
    static var fixture: LessonSnapshot { try! Fixture.decode(LessonSnapshot.self, Fixture.value("snapshot")) }
}

func fixtureEvents() -> [LessonEvent] {
    Fixture.items("events").map { try! Fixture.decode(LessonEvent.self, $0) }
}

func turn(_ id: String, _ status: TurnStatus, learner: String, reason: String? = nil) -> Turn {
    Turn(id: id, lessonId: "lsn_01", status: status, learnerMessageId: learner, adapter: "demo", model: nil,
         createdAt: "2026-12-04T10:00:00Z", completedAt: nil, reason: reason, error: nil)
}

func message(_ id: String, turn: String, _ author: MessageAuthor, _ text: String = "x") -> Message {
    Message(id: id, lessonId: "lsn_01", turnId: turn, author: author, text: text, createdAt: "2026-12-04T10:00:00Z")
}

func event(_ seq: Int, _ type: String, _ result: [String: Any]) -> LessonEvent {
    let obj: [String: Any] = ["schemaVersion": 1, "sequence": seq, "type": type, "lessonId": "lsn_01", "commandId": NSNull(), "result": result]
    return try! JSONDecoder().decode(LessonEvent.self, from: JSONSerialization.data(withJSONObject: obj))
}

func encodeDict<T: Encodable>(_ v: T) -> [String: Any] {
    try! JSONSerialization.jsonObject(with: JSONEncoder().encode(v)) as! [String: Any]
}
