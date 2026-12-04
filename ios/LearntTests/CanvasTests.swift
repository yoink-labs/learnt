import XCTest
@testable import learnt

func obj(_ id: String, kind: ObjectKind = .rect, x: Double = 0, y: Double = 0, w: Double = 100, h: Double = 100,
         text: String = "", rev: Int = 1, anchor: String? = nil, from: String? = nil, to: String? = nil,
         points: [PathPoint]? = nil, createdBy: EditAuthor = .learner) -> CanvasObject {
    CanvasObject(id: id, lessonId: "lsn_01", kind: kind, x: x, y: y, width: w, height: h, text: text, points: points,
                 anchorId: anchor, fromId: from, toId: to, revision: rev, deleted: false, author: createdBy, createdBy: createdBy,
                 createdAt: "a", updatedAt: "a")
}

/// Canvas geometry: the same cases as shared/test/canvasGeometry.test.ts, plus viewport math and hit testing.
final class CanvasGeometryTests: XCTestCase {
    func testSimplifyKeepsCorners() {
        let line = (0..<50).map { PathPoint(x: Double($0), y: $0 % 2 == 1 ? 0.2 : 0) }
        XCTAssertEqual(CanvasGeometry.simplify(line, tolerance: 1), [PathPoint(x: 0, y: 0), PathPoint(x: 49, y: 0.2)])
        let corner = (0..<10).map { PathPoint(x: Double($0) * 10, y: 0) } + (0..<10).map { PathPoint(x: 90, y: Double($0 + 1) * 10) }
        XCTAssertEqual(CanvasGeometry.simplify(corner, tolerance: 1), [PathPoint(x: 0, y: 0), PathPoint(x: 90, y: 0), PathPoint(x: 90, y: 100)])
    }

    func testLabelsFollowTheirAnchorAndHideWithIt() {
        let ring = obj("ring", kind: .ellipse, x: 300, y: 50)
        let label = obj("label", kind: .text, x: 20, y: -30, w: 80, h: 24, anchor: "ring")
        let note = obj("note", kind: .text, x: 5, y: 5)
        let placed = CanvasGeometry.layout([ring, label, note])
        XCTAssertEqual(placed.map { [$0.id, "\(Int($0.object.x))", "\(Int($0.object.y))"] }, [["ring", "300", "50"], ["label", "320", "20"], ["note", "5", "5"]])
        XCTAssertEqual(CanvasGeometry.layout([label, note]).map(\.id), ["note"])
    }

    func testArrowEndsAttachToEdges() {
        let a = obj("a")
        let b = obj("b", kind: .ellipse, x: 300)
        let arrow = obj("arr", kind: .arrow, x: 50, y: 50, w: 300, h: 1, from: "a", to: "b", points: [PathPoint(x: 0, y: 0), PathPoint(x: 300, y: 0)])
        let placed = CanvasGeometry.layout([a, b, arrow]).first { $0.id == "arr" }!
        XCTAssertEqual(placed.ends?.0, PathPoint(x: 100, y: 50))
        XCTAssertEqual(placed.ends?.1, PathPoint(x: 300, y: 50))
        XCTAssertEqual(placed.bounds, Rect(x: 100, y: 50, width: 200, height: 1))
        let loose = CanvasGeometry.layout([arrow]).first!
        XCTAssertEqual(loose.ends?.0, PathPoint(x: 50, y: 50))
        XCTAssertEqual(loose.ends?.1, PathPoint(x: 350, y: 50))
        XCTAssertEqual(CanvasGeometry.edgePoint(b.geometry, kind: .ellipse, toward: PathPoint(x: 350, y: 300)), PathPoint(x: 350, y: 100))
    }

    func testViewportRoundTripsAndZoomKeepsTheAnchorFixed() {
        let v = Viewport(x: -80, y: -60, zoom: 1.5)
        let world = ViewportMath.screenToWorld(v, CGPoint(x: 120, y: 90))
        XCTAssertEqual(ViewportMath.worldToScreen(v, world), CGPoint(x: 120, y: 90))
        let zoomed = ViewportMath.zoomAt(v, factor: 2, at: CGPoint(x: 120, y: 90))
        XCTAssertEqual(zoomed.zoom, 3)
        let after = ViewportMath.screenToWorld(zoomed, CGPoint(x: 120, y: 90))
        XCTAssertEqual(after.x, world.x, accuracy: 1e-9)
        XCTAssertEqual(after.y, world.y, accuracy: 1e-9)
        XCTAssertEqual(ViewportMath.zoomAt(v, factor: 100, at: .zero).zoom, CanvasLimits.zoomMax)
        XCTAssertEqual(ViewportMath.panBy(v, dx: 30, dy: -15), Viewport(x: -100, y: -50, zoom: 1.5))
        XCTAssertNil(ViewportMath.sanitize(Viewport(x: .nan, y: 0, zoom: 1)))
        XCTAssertEqual(ViewportMath.sanitize(Viewport(x: 2e7, y: 0, zoom: 50)), Viewport(x: CanvasLimits.worldLimit, y: 0, zoom: CanvasLimits.zoomMax))
    }

    func testFitCentersContent() {
        let v = ViewportMath.fit(Rect(x: 0, y: 0, width: 200, height: 100), screen: CGSize(width: 400, height: 400))
        XCTAssertEqual(v.zoom, 1)
        let c = ViewportMath.worldToScreen(v, PathPoint(x: 100, y: 50))
        XCTAssertEqual(c.x, 200, accuracy: 1e-9)
        XCTAssertEqual(c.y, 200, accuracy: 1e-9)
    }

    func testHitTestingPrefersTheTopmostAndUsesTolerances() {
        let box = obj("box", x: 0, y: 0)
        let ring = obj("ring", kind: .ring, x: 200, y: 0, w: 100, h: 100)
        let arrow = obj("arr", kind: .arrow, x: 0, y: 200, w: 100, h: 1, points: [PathPoint(x: 0, y: 0), PathPoint(x: 100, y: 0)])
        let note = obj("note", kind: .text, x: 50, y: 50, w: 20, h: 20)
        let placed = CanvasGeometry.layout([box, ring, arrow, note])
        XCTAssertEqual(CanvasGeometry.hit(placed, at: PathPoint(x: 55, y: 55), tolerance: 2)?.id, "note")
        XCTAssertEqual(CanvasGeometry.hit(placed, at: PathPoint(x: 10, y: 10), tolerance: 2)?.id, "box")
        XCTAssertEqual(CanvasGeometry.hit(placed, at: PathPoint(x: 250, y: 50), tolerance: 2)?.id, "ring")
        XCTAssertEqual(CanvasGeometry.hit(placed, at: PathPoint(x: 50, y: 205), tolerance: 6)?.id, "arr")
        XCTAssertNil(CanvasGeometry.hit(placed, at: PathPoint(x: 50, y: 215), tolerance: 6))
        XCTAssertNil(CanvasGeometry.hit(placed, at: PathPoint(x: 150, y: 150), tolerance: 2))
    }
}

/// The canvas reducer: optimistic edits, settle by command ID, stale revisions kept as drafts (shared/test/canvasState.test.ts).
final class CanvasStateTests: XCTestCase {
    private func objectEvent(_ seq: Int, _ type: String, _ o: CanvasObject, commandId: String?) -> LessonEvent {
        let payload: [String: Any] = [
            "schemaVersion": 1, "sequence": seq, "type": type, "lessonId": "lsn_01", "commandId": commandId ?? NSNull(),
            "result": ["object": encodeDict(o), "revision": ["revision": o.revision, "parentRevision": NSNull(), "author": "learner", "turnId": NSNull(), "gestureId": NSNull()]],
        ]
        return try! JSONDecoder().decode(LessonEvent.self, from: JSONSerialization.data(withJSONObject: payload))
    }

    func testFixtureCanvasEventsDecodeAsObjects() throws {
        for e in Fixture.items("canvas", "events") {
            let event = try Fixture.decode(LessonEvent.self, e)
            XCTAssertEqual(event.objectResult?.object.id, "ring-a")
            XCTAssertEqual(event.objectResult?.revision.parentRevision, 3)
        }
        let receipt = try Fixture.decode(CommandReceipt<ObjectCommandResult>.self, Fixture.items("canvas", "receipts")[0])
        XCTAssertEqual(receipt.result.revision, 4)
        let stale = try Fixture.decode(APIErrorBody.self, Fixture.value("canvas", "staleRevision"))
        XCTAssertEqual(try stale.error.current?.decode(CanvasObject.self).revision, 5)
        let view = try Fixture.decode(ViewState.self, Fixture.value("canvas", "viewState"))
        XCTAssertEqual(view.viewport, Viewport(x: -300.5, y: -180, zoom: 1.25))
    }

    func testObjectCommandsEncodeAsTheFixture() throws {
        let commands = Fixture.items("canvas", "commands")
        XCTAssertEqual(try Fixture.canonical(LessonCommand.objectUpdate(commandId: "c16", objectId: "ring-a", expectedRevision: 3,
                                                                       patch: ObjectPatch(x: -100, y: -120), gestureId: "g_drag_1")), commands[1])
        XCTAssertEqual(try Fixture.canonical(LessonCommand.objectLabel(commandId: "c17", objectId: "ring-a", expectedRevision: 4, text: "Distance to receiver")), commands[2])
        XCTAssertEqual(try Fixture.canonical(LessonCommand.objectDelete(commandId: "c18", objectId: "ring-a", expectedRevision: 5)), commands[3])
        XCTAssertEqual(try Fixture.canonical(LessonCommand.objectDelete(commandId: "c19", objectId: "ring-a", expectedRevision: 6, restore: true)), commands[4])
        XCTAssertEqual(try Fixture.canonical(SaveViewStateRequest(viewport: Viewport(x: -300.5, y: -180, zoom: 1.25), selectedObjectId: "ring-a", split: 0.38)),
                       Fixture.value("canvas", "saveViewState"))
        let cleared = encodeDict(SaveViewStateRequest(viewport: .default, selectedObjectId: nil, split: nil))
        XCTAssertTrue(cleared["selectedObjectId"] is NSNull)
    }

    func testOptimisticMoveSettlesByCommandId() {
        var s = CanvasState()
        s.load([obj("a", x: 0, y: 0)])
        s.submit(.init(commandId: "c1", objectId: "a", op: .update, baseRevision: 1, patch: ObjectPatch(x: 40, y: 10)))
        XCTAssertEqual(s.visible.first?.x, 40, "drawn where the learner dropped it before the host answers")
        XCTAssertTrue(s.isPending("a"))
        s.apply(objectEvent(2, "object.updated", obj("a", x: 40, y: 10, rev: 2), commandId: "c1"))
        XCTAssertFalse(s.isPending("a"))
        XCTAssertEqual(s.objects["a"]?.revision, 2)
        // An older revision never overwrites a newer one.
        s.upsert(obj("a", x: 0, rev: 1))
        XCTAssertEqual(s.objects["a"]?.x, 40)
    }

    func testStaleRevisionKeepsTheDraftUntilReappliedOrDiscarded() {
        var s = CanvasState()
        s.load([obj("a", text: "Satellite A", rev: 4)])
        s.submit(.init(commandId: "c1", objectId: "a", op: .update, baseRevision: 4, patch: ObjectPatch(text: "Distance to receiver")))
        s.reject(commandId: "c1", current: obj("a", text: "Range to A", rev: 5))
        XCTAssertEqual(s.visible.first?.text, "Range to A", "the host's version shows")
        XCTAssertEqual(s.conflicts["a"]?.draft.text, "Distance to receiver", "the learner's draft is kept")
        XCTAssertEqual(s.conflicts["a"]?.current.revision, 5)

        // Another device edits again: the conflict tracks the latest revision.
        s.apply(objectEvent(9, "object.updated", obj("a", text: "Range", rev: 6), commandId: nil))
        XCTAssertEqual(s.conflicts["a"]?.current.revision, 6)

        // A snapshot reload keeps the conflict.
        s.load([obj("a", text: "Range", rev: 6)])
        XCTAssertNotNil(s.conflicts["a"])

        let edit = s.reapply(objectId: "a", commandId: "c2")
        XCTAssertEqual(edit?.baseRevision, 6)
        XCTAssertEqual(edit?.patch.text, "Distance to receiver")
        XCTAssertNil(s.conflicts["a"])
        XCTAssertEqual(s.visible.first?.text, "Distance to receiver")

        var t = CanvasState()
        t.load([obj("a", rev: 1)])
        t.submit(.init(commandId: "x", objectId: "a", op: .update, baseRevision: 1, patch: ObjectPatch(x: 5)))
        t.reject(commandId: "x", current: obj("a", rev: 2))
        t.submit(.init(commandId: "y", objectId: "a", op: .update, baseRevision: 1, patch: ObjectPatch(y: 7)))
        t.reject(commandId: "y", current: obj("a", rev: 2))
        XCTAssertEqual(t.conflicts["a"]?.draft, ObjectPatch(x: 5, y: 7), "two rejected drafts merge")
        t.discard(objectId: "a")
        XCTAssertNil(t.conflicts["a"])
    }

    func testDeleteRestoreAndDrop() {
        var s = CanvasState()
        s.load([obj("a"), obj("b")])
        s.submit(.init(commandId: "d", objectId: "a", op: .delete, baseRevision: 1, patch: ObjectPatch()))
        XCTAssertEqual(s.visible.map(\.id), ["b"])
        s.drop(commandId: "d")
        XCTAssertEqual(s.visible.map(\.id), ["a", "b"])
        var deleted = obj("a", rev: 2)
        deleted.deleted = true
        s.apply(objectEvent(3, "object.deleted", deleted, commandId: nil))
        XCTAssertEqual(s.visible.map(\.id), ["b"])
        XCTAssertNotNil(s.objects["a"], "deleted objects stay recoverable")
    }
}
