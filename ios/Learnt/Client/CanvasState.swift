import Foundation

/// Client canvas reconciliation (shared/src/canvasState.ts): committed objects from the snapshot and object
/// events, the edits this phone sent that the host hasn't answered (drawn optimistically on top), and
/// conflicts: edits the host rejected as stale, kept as a draft next to the host's current object until the
/// learner reapplies or discards them. Event order and gaps are enforced by LessonState, which feeds this.
struct CanvasState: Equatable, Sendable {
    enum EditOp: String, Sendable { case create, update, delete, restore }

    struct PendingEdit: Equatable, Sendable {
        var commandId: String
        var objectId: String
        var op: EditOp
        /// expectedRevision sent with the command.
        var baseRevision: Int
        var patch: ObjectPatch
        /// For create.
        var kind: ObjectKind? = nil
    }

    struct Conflict: Equatable, Sendable {
        var objectId: String
        var op: EditOp
        /// The learner's edit that was not applied.
        var draft: ObjectPatch
        var baseRevision: Int
        /// The host's latest object (kept current by later events).
        var current: CanvasObject
    }

    /// Committed objects, including deleted ones.
    var objects: [String: CanvasObject] = [:]
    var pending: [PendingEdit] = []
    var conflicts: [String: Conflict] = [:]

    /// Start (or restart) from a snapshot's objects. Pending edits and conflicts survive a reload.
    mutating func load(_ snapshotObjects: [CanvasObject]) {
        objects = Dictionary(snapshotObjects.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b })
        for (id, c) in conflicts { conflicts[id]?.current = Self.newer(c.current, objects[id]) }
    }

    private static func newer(_ a: CanvasObject, _ b: CanvasObject?) -> CanvasObject {
        if let b, b.revision > a.revision { return b }
        return a
    }

    /// Upsert a committed object unless the same or a later revision is already known.
    mutating func upsert(_ object: CanvasObject) {
        if let known = objects[object.id], known.revision >= object.revision { return }
        objects[object.id] = object
        if let c = conflicts[object.id] { conflicts[object.id]?.current = Self.newer(c.current, object) }
    }

    /// Apply one committed object event (the lesson reducer already checked its sequence).
    mutating func apply(_ event: LessonEvent) {
        guard let result = event.objectResult else { return }
        if let commandId = event.commandId { settle(commandId: commandId, object: result.object) } else { upsert(result.object) }
    }

    mutating func submit(_ edit: PendingEdit) {
        pending.removeAll { $0.commandId == edit.commandId }
        pending.append(edit)
    }

    /// The host accepted the edit.
    mutating func settle(commandId: String, object: CanvasObject) {
        pending.removeAll { $0.commandId == commandId }
        upsert(object)
    }

    /// The host rejected the edit as stale: nothing was written; keep the draft as a conflict.
    mutating func reject(commandId: String, current: CanvasObject) {
        let edit = pending.first { $0.commandId == commandId }
        pending.removeAll { $0.commandId == commandId }
        upsert(current)
        guard let edit else { return }
        let earlier = conflicts[edit.objectId]
        conflicts[edit.objectId] = Conflict(
            objectId: edit.objectId,
            op: edit.op,
            // Two rejected drafts on one object merge; the later edit wins per prop.
            draft: earlier.map { $0.op == edit.op ? $0.draft.merged(with: edit.patch) : edit.patch } ?? edit.patch,
            baseRevision: edit.baseRevision,
            current: Self.newer(current, objects[edit.objectId])
        )
    }

    /// The edit failed for another reason (validation, network): drop the optimistic change.
    mutating func drop(commandId: String) { pending.removeAll { $0.commandId == commandId } }

    /// Turn a conflict back into a pending edit on the current revision.
    mutating func reapply(objectId: String, commandId: String) -> PendingEdit? {
        guard let c = conflicts.removeValue(forKey: objectId) else { return nil }
        let edit = PendingEdit(commandId: commandId, objectId: objectId, op: c.op, baseRevision: c.current.revision, patch: c.draft)
        submit(edit)
        return edit
    }

    mutating func discard(objectId: String) { conflicts[objectId] = nil }

    /// Live objects as this phone draws them: committed state plus pending edits, in creation order.
    var visible: [CanvasObject] {
        var view = objects
        for edit in pending {
            if edit.op == .create, view[edit.objectId] == nil {
                // Drawn on top until the host answers.
                view[edit.objectId] = edit.patch.applied(to: CanvasObject(
                    id: edit.objectId, lessonId: "", kind: edit.kind ?? .text, x: 0, y: 0, width: 1, height: 1, text: "",
                    revision: 0, deleted: false, author: .learner, createdBy: .learner, createdAt: "~pending", updatedAt: "~pending"))
                continue
            }
            guard let base = view[edit.objectId] else { continue }
            switch edit.op {
            case .update: view[edit.objectId] = edit.patch.applied(to: base)
            case .delete: view[edit.objectId]?.deleted = true
            case .restore: view[edit.objectId]?.deleted = false
            case .create: break
            }
        }
        return view.values.filter { !$0.deleted }.sorted { ($0.createdAt, $0.id) < ($1.createdAt, $1.id) }
    }

    func isPending(_ objectId: String) -> Bool { pending.contains { $0.objectId == objectId } }
}
