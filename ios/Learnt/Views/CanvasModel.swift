import Foundation
import Observation
import UIKit

/// One lesson's canvas on the phone: objects folded from the lesson feed, optimistic edits, stale-revision
/// conflicts that keep the draft, the selection and the viewport saved per client (GET/PUT …/views/{clientId}).
@MainActor
@Observable
final class CanvasModel {
    let lessonId: String
    let api: HostAPI
    let clientId: String
    let feed: LessonFeed

    private(set) var state = CanvasState()
    var viewport: Viewport = .default
    var selectedId: String? { didSet { if selectedId != oldValue { scheduleViewSave() } } }
    private(set) var viewLoaded = false
    var error: String?
    /// Mark mode: a tap places a candidate mark (or removes one).
    var marking = false
    /// The latest graded attempt's marks: true within tolerance.
    var gradedMarks: [String: Bool] = [:]

    /// The object whose label editor is open, with the revision the learner started from.
    var labelEditor: LabelEditor?

    struct LabelEditor: Identifiable, Equatable {
        var object: CanvasObject
        var baseRevision: Int?
        var id: String { object.id }
    }
    private(set) var images: [String: UIImage] = [:]

    @ObservationIgnored private var generation = -1
    @ObservationIgnored private var appliedOther = 0
    @ObservationIgnored private var viewSave: Task<Void, Never>?
    @ObservationIgnored private var loadingImages = Set<String>()
    @ObservationIgnored let intents = Intents()

    init(lessonId: String, api: HostAPI, clientId: String, feed: LessonFeed) {
        self.lessonId = lessonId
        self.api = api
        self.clientId = clientId
        self.feed = feed
    }

    var placed: [PlacedObject] { CanvasGeometry.layout(state.visible) }
    var selected: CanvasObject? { selectedId.flatMap { id in state.visible.first { $0.id == id } } }
    var conflict: CanvasState.Conflict? { selectedId.flatMap { state.conflicts[$0] } ?? state.conflicts.values.first }

    // MARK: feed

    /// Fold the feed: a new snapshot reloads the objects; later events apply in order.
    func sync() {
        if feed.snapshotGeneration != generation {
            generation = feed.snapshotGeneration
            appliedOther = 0
            state.load(feed.snapshotObjects.compactMap { try? $0.decode(CanvasObject.self) })
        }
        let others = feed.state?.otherEvents ?? []
        if appliedOther > others.count { appliedOther = 0 }
        for e in others.dropFirst(appliedOther) { state.apply(e) }
        appliedOther = others.count
        for o in state.visible where o.kind == .image { loadImage(o.assetHash) }
    }

    // MARK: view state

    struct ViewResponse: Decodable { var view: ViewState? }

    func loadView(screen: CGSize) async {
        let saved = try? await api.call("GET", "/lessons/\(lessonId)/views/\(clientId)", as: ViewResponse.self).view
        if let saved, let v = ViewportMath.sanitize(saved.viewport) {
            viewport = v
            selectedId = saved.selectedObjectId
        } else if let bounds = CanvasGeometry.contentBounds(placed) {
            viewport = ViewportMath.fit(bounds, screen: screen)
        }
        viewLoaded = true
    }

    func viewportChanged() { scheduleViewSave() }

    private func scheduleViewSave() {
        guard viewLoaded else { return }
        viewSave?.cancel()
        let body = SaveViewStateRequest(viewport: viewport, selectedObjectId: selectedId, split: nil)
        viewSave = Task { [api, lessonId, clientId] in
            try? await Task.sleep(for: .milliseconds(500))
            guard !Task.isCancelled else { return }
            _ = try? await api.call("PUT", "/lessons/\(lessonId)/views/\(clientId)", body: JSONEncoder().encode(body), as: ViewResponse.self)
        }
    }

    // MARK: edits

    /// Move an object by a world delta as one gesture (one history step on the host).
    func move(_ objectId: String, by dx: Double, _ dy: Double) async {
        guard let o = state.objects[objectId], dx != 0 || dy != 0 else { return }
        let base = state.visible.first { $0.id == objectId } ?? o
        let patch = ObjectPatch(x: (base.x + dx).rounded(), y: (base.y + dy).rounded())
        await edit(objectId, op: .update, patch: patch) { id, rev in
            .objectUpdate(commandId: id, objectId: objectId, expectedRevision: rev, patch: patch, gestureId: "gst:\(id)")
        }
    }

    /// `base`: the revision the learner was looking at when they started editing, so a change made meanwhile
    /// (by the tutor or another device) comes back as a conflict instead of being overwritten.
    func relabel(_ objectId: String, text: String, base: Int? = nil) async {
        let patch = ObjectPatch(text: String(text.prefix(CanvasLimits.labelMax)))
        await edit(objectId, op: .update, patch: patch, base: base) { id, rev in
            .objectLabel(commandId: id, objectId: objectId, expectedRevision: rev, text: patch.text ?? "")
        }
    }

    func delete(_ objectId: String) async {
        await edit(objectId, op: .delete, patch: ObjectPatch()) { id, rev in .objectDelete(commandId: id, objectId: objectId, expectedRevision: rev) }
        if selectedId == objectId { selectedId = nil }
    }

    /// Submit an edit on the object's latest known revision; a stale revision keeps the draft as a conflict.
    private func edit(_ objectId: String, op: CanvasState.EditOp, patch: ObjectPatch, base: Int? = nil,
                      make: @escaping (String, Int) -> LessonCommand) async {
        guard let committed = state.objects[objectId] else { return }
        let revision = base ?? committed.revision
        let key = "\(op.rawValue):\(objectId):\(revision):\(String(describing: patch))"
        error = nil
        let commandId = intents.ids.id(for: key)
        state.submit(.init(commandId: commandId, objectId: objectId, op: op, baseRevision: revision, patch: patch))
        do {
            try await intents.once(key) { [api, lessonId] id in
                let receipt = try await api.command(lessonId: lessonId, make(id, revision), result: ObjectCommandResult.self)
                self.state.settle(commandId: id, object: receipt.result.object)
            }
        } catch let e as HostError where e.status == 409 {
            if let current = try? e.current?.decode(CanvasObject.self) {
                state.reject(commandId: commandId, current: current)
            } else {
                state.drop(commandId: commandId)
                error = e.message
            }
        } catch let e as HostError where e.isNetwork {
            // Kept pending: the same command ID goes again on the next attempt, so it applies once.
            state.drop(commandId: commandId)
            error = "Couldn't reach learnt. Your change wasn't saved yet — try again."
        } catch {
            state.drop(commandId: commandId)
            self.error = errorText(error)
        }
    }

    /// Apply the learner's kept draft again on the host's current revision.
    func reapplyConflict(_ objectId: String) async {
        guard let c = state.conflicts[objectId] else { return }
        state.discard(objectId: objectId)
        let patch = c.draft
        let current = c.current.revision
        switch c.op {
        case .update:
            await edit(objectId, op: .update, patch: patch, base: current) { id, rev in
                if let text = patch.text, patch.x == nil, patch.y == nil, patch.width == nil, patch.height == nil, patch.points == nil {
                    return .objectLabel(commandId: id, objectId: objectId, expectedRevision: rev, text: text)
                }
                return .objectUpdate(commandId: id, objectId: objectId, expectedRevision: rev, patch: patch)
            }
        case .delete, .restore:
            await edit(objectId, op: c.op, patch: patch, base: current) { id, rev in
                .objectDelete(commandId: id, objectId: objectId, expectedRevision: rev, restore: c.op == .restore)
            }
        case .create:
            break
        }
    }

    func discardConflict(_ objectId: String) { state.discard(objectId: objectId) }

    // MARK: marks

    /// Place a candidate mark at a world point (one gesture). Shown at once; the host assigns nothing but the revision.
    func placeMark(at p: PathPoint) async {
        let objectId = "mark_" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased().prefix(20)
        let box = Rings.markBox(PathPoint(x: p.x.rounded(), y: p.y.rounded()))
        let commandId = newCommandId()
        state.submit(.init(commandId: commandId, objectId: String(objectId), op: .create, baseRevision: 0,
                           patch: ObjectPatch(x: box.x, y: box.y, width: box.width, height: box.height, text: ""), kind: .mark))
        error = nil
        do {
            let receipt = try await api.command(lessonId: lessonId, .createObject(commandId: commandId, objectId: String(objectId), kind: .mark, box: box, gestureId: "gst:\(commandId)"), result: ObjectCommandResult.self)
            state.settle(commandId: commandId, object: receipt.result.object)
        } catch {
            state.drop(commandId: commandId)
            self.error = errorText(error)
        }
    }

    /// Live candidate marks (committed only: a pending mark can't be submitted yet).
    var committedMarks: [CanvasObject] { state.visible.filter { $0.kind == .mark && $0.revision > 0 } }

    /// The revision of every live object, as the learner reviewed it (sent with Check my answer).
    var liveRevisions: [String: Int] {
        Dictionary(state.objects.values.filter { !$0.deleted }.map { ($0.id, $0.revision) }, uniquingKeysWith: { a, _ in a })
    }

    /// A ring whose center is within `radius` screen points of `p`, for dragging centers without selecting first.
    func ringCenter(near p: CGPoint, radius: Double = 28) -> CanvasObject? {
        placed.map(\.object).filter { $0.kind == .ring }.min { a, b in
            dist(a, p) < dist(b, p)
        }.flatMap { dist($0, p) <= radius ? $0 : nil }
    }

    private func dist(_ o: CanvasObject, _ p: CGPoint) -> Double {
        let c = ViewportMath.worldToScreen(viewport, o.geometry.center)
        return hypot(c.x - p.x, c.y - p.y)
    }

    // MARK: images

    private func loadImage(_ hash: String?) {
        guard let hash, images[hash] == nil, !loadingImages.contains(hash) else { return }
        loadingImages.insert(hash)
        Task { [api] in
            defer { loadingImages.remove(hash) }
            guard let (data, response) = try? await api.transport.send(api.request("GET", "/assets/\(hash)")),
                  response.statusCode == 200, let image = UIImage(data: data) else { return }
            images[hash] = image
        }
    }
}
