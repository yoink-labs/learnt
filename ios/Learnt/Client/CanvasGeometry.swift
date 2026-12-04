import CoreGraphics
import Foundation

/// A world-space rectangle (x/y top-left).
struct Rect: Hashable, Sendable {
    var x: Double
    var y: Double
    var width: Double
    var height: Double

    var center: PathPoint { PathPoint(x: x + width / 2, y: y + height / 2) }
    var cgRect: CGRect { CGRect(x: x, y: y, width: width, height: height) }

    func contains(_ p: PathPoint, slop: Double = 0) -> Bool {
        p.x >= x - slop && p.x <= x + width + slop && p.y >= y - slop && p.y <= y + height + slop
    }
}

// MARK: - Viewport (shared/src/viewport.ts)

enum ViewportMath {
    static func clampZoom(_ z: Double) -> Double { min(CanvasLimits.zoomMax, max(CanvasLimits.zoomMin, z)) }
    static func clampWorld(_ v: Double) -> Double { min(CanvasLimits.worldLimit, max(-CanvasLimits.worldLimit, v)) }

    static func screenToWorld(_ v: Viewport, _ p: CGPoint) -> PathPoint {
        PathPoint(x: v.x + p.x / v.zoom, y: v.y + p.y / v.zoom)
    }

    static func worldToScreen(_ v: Viewport, _ p: PathPoint) -> CGPoint {
        CGPoint(x: (p.x - v.x) * v.zoom, y: (p.y - v.y) * v.zoom)
    }

    /// Pan by a screen-space delta.
    static func panBy(_ v: Viewport, dx: Double, dy: Double) -> Viewport {
        Viewport(x: clampWorld(v.x - dx / v.zoom), y: clampWorld(v.y - dy / v.zoom), zoom: v.zoom)
    }

    /// Zoom by `factor`, keeping the world point under screen point `at` fixed.
    static func zoomAt(_ v: Viewport, factor: Double, at: CGPoint) -> Viewport {
        let zoom = clampZoom(v.zoom * factor)
        let anchor = screenToWorld(v, at)
        return Viewport(x: clampWorld(anchor.x - at.x / zoom), y: clampWorld(anchor.y - at.y / zoom), zoom: zoom)
    }

    /// Center on a world rectangle without changing zoom.
    static func centerOn(_ v: Viewport, _ box: Rect, screen: CGSize) -> Viewport {
        Viewport(x: clampWorld(box.x + box.width / 2 - screen.width / 2 / v.zoom),
                 y: clampWorld(box.y + box.height / 2 - screen.height / 2 / v.zoom), zoom: v.zoom)
    }

    /// Fit a world rectangle with a margin, zoom capped at 1.
    static func fit(_ box: Rect, screen: CGSize, margin: Double = 24) -> Viewport {
        guard screen.width > 0, screen.height > 0 else { return .default }
        let zoom = clampZoom(min(1, min((screen.width - 2 * margin) / max(box.width, 1), (screen.height - 2 * margin) / max(box.height, 1))))
        return centerOn(Viewport(x: 0, y: 0, zoom: zoom), box, screen: screen)
    }

    static func sanitize(_ v: Viewport) -> Viewport? {
        guard v.x.isFinite, v.y.isFinite, v.zoom.isFinite else { return nil }
        return Viewport(x: clampWorld(v.x), y: clampWorld(v.y), zoom: clampZoom(v.zoom))
    }
}

// MARK: - Layout (shared/src/canvasGeometry.ts)

/// An object as drawn: absolute position (labels resolved) and, for arrows, both ends in world space.
struct PlacedObject: Hashable, Identifiable, Sendable {
    var object: CanvasObject
    var ends: (PathPoint, PathPoint)?

    var id: String { object.id }

    static func == (a: PlacedObject, b: PlacedObject) -> Bool {
        a.object == b.object && a.ends?.0 == b.ends?.0 && a.ends?.1 == b.ends?.1
    }
    func hash(into h: inout Hasher) { h.combine(object) }

    /// Bounding box (arrows use their resolved ends).
    var bounds: Rect {
        guard let (a, b) = ends else { return object.geometry }
        return Rect(x: min(a.x, b.x), y: min(a.y, b.y), width: max(1, abs(a.x - b.x)), height: max(1, abs(a.y - b.y)))
    }
}

enum CanvasGeometry {
    /// Where the line from the box's center towards `toward` leaves the box (or ellipse/ring).
    static func edgePoint(_ box: Rect, kind: ObjectKind, toward: PathPoint) -> PathPoint {
        let c = box.center
        let dx = toward.x - c.x, dy = toward.y - c.y
        if dx == 0 && dy == 0 { return c }
        let rx = box.width / 2, ry = box.height / 2
        var t: Double
        if kind == .ellipse || kind == .ring {
            t = 1 / sqrt((dx * dx) / (rx * rx) + (dy * dy) / (ry * ry))
        } else {
            t = min(dx != 0 ? rx / abs(dx) : .infinity, dy != 0 ? ry / abs(dy) : .infinity)
        }
        t = min(t, 1)
        return PathPoint(x: c.x + dx * t, y: c.y + dy * t)
    }

    /// Lay out visible objects: labels follow their anchor (hidden with it), attached arrow ends meet the edge.
    static func layout(_ objects: [CanvasObject]) -> [PlacedObject] {
        let byId = Dictionary(objects.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var placed: [CanvasObject] = []
        for o in objects {
            if let anchorId = o.anchorId {
                guard let anchor = byId[anchorId], anchor.anchorId == nil else { continue }
                var p = o
                p.x = anchor.x + o.x
                p.y = anchor.y + o.y
                placed.append(p)
            } else {
                placed.append(o)
            }
        }
        let visible = Dictionary(placed.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        return placed.map { o in
            PlacedObject(object: o, ends: o.kind == .arrow ? arrowEnds(o, visible) : nil)
        }
    }

    private static func arrowEnds(_ o: CanvasObject, _ byId: [String: CanvasObject]) -> (PathPoint, PathPoint) {
        let pts = o.points ?? []
        let p0 = pts.first ?? PathPoint(x: 0, y: 0)
        let p1 = pts.count > 1 ? pts[1] : PathPoint(x: o.width, y: o.height)
        let from = o.fromId.flatMap { byId[$0] }.flatMap { $0.kind == .arrow ? nil : $0 }
        let to = o.toId.flatMap { byId[$0] }.flatMap { $0.kind == .arrow ? nil : $0 }
        var a = PathPoint(x: o.x + p0.x, y: o.y + p0.y)
        var b = PathPoint(x: o.x + p1.x, y: o.y + p1.y)
        let aimA = to?.geometry.center ?? b
        let aimB = from?.geometry.center ?? a
        if let from { a = edgePoint(from.geometry, kind: from.kind, toward: aimA) }
        if let to { b = edgePoint(to.geometry, kind: to.kind, toward: aimB) }
        return (a, b)
    }

    /// Ramer–Douglas–Peucker simplification.
    static func simplify(_ points: [PathPoint], tolerance: Double = 1.5) -> [PathPoint] {
        guard points.count > 2 else { return points }
        var keep = [Bool](repeating: false, count: points.count)
        keep[0] = true
        keep[points.count - 1] = true
        var stack = [(0, points.count - 1)]
        while let (a, b) = stack.popLast() {
            var worst = -1
            var dist = tolerance
            for i in (a + 1)..<b {
                let d = segmentDistance(points[i], points[a], points[b])
                if d > dist { dist = d; worst = i }
            }
            if worst >= 0 {
                keep[worst] = true
                stack.append((a, worst))
                stack.append((worst, b))
            }
        }
        return points.enumerated().filter { keep[$0.offset] }.map(\.element)
    }

    static func segmentDistance(_ p: PathPoint, _ a: PathPoint, _ b: PathPoint) -> Double {
        let dx = b.x - a.x, dy = b.y - a.y
        let len2 = dx * dx + dy * dy
        let t = len2 > 0 ? max(0, min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0
        return hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
    }

    /// Hit test in world space: the topmost object under `p`. Lines and strokes use a distance tolerance
    /// (in world units, so it scales with zoom), rings their circle's outline or inside, marks their box.
    static func hit(_ placed: [PlacedObject], at p: PathPoint, tolerance: Double) -> PlacedObject? {
        for item in placed.reversed() {
            let o = item.object
            switch o.kind {
            case .arrow:
                if let (a, b) = item.ends, segmentDistance(p, a, b) <= tolerance { return item }
            case .pen:
                let pts = (o.points ?? []).map { PathPoint(x: o.x + $0.x, y: o.y + $0.y) }
                for i in pts.indices.dropFirst() where segmentDistance(p, pts[i - 1], pts[i]) <= tolerance { return item }
                if pts.count == 1, hypot(p.x - pts[0].x, p.y - pts[0].y) <= tolerance { return item }
            case .ring:
                let c = o.geometry.center
                if hypot(p.x - c.x, p.y - c.y) <= o.width / 2 + tolerance { return item }
            case .ellipse:
                let c = o.geometry.center
                let rx = max(o.width / 2 + tolerance, 1), ry = max(o.height / 2 + tolerance, 1)
                if pow((p.x - c.x) / rx, 2) + pow((p.y - c.y) / ry, 2) <= 1 { return item }
            default:
                if o.geometry.contains(p, slop: tolerance) { return item }
            }
        }
        return nil
    }

    /// The bounding box of everything visible, or nil when empty.
    static func contentBounds(_ placed: [PlacedObject]) -> Rect? {
        guard let first = placed.first?.bounds else { return nil }
        var minX = first.x, minY = first.y, maxX = first.x + first.width, maxY = first.y + first.height
        for b in placed.map(\.bounds) {
            minX = min(minX, b.x); minY = min(minY, b.y); maxX = max(maxX, b.x + b.width); maxY = max(maxY, b.y + b.height)
        }
        return Rect(x: minX, y: minY, width: maxX - minX, height: maxY - minY)
    }
}
