import Foundation

/// GPS distance rings (shared/src/rings.ts): pure geometry computed from the rings' parameters, so intersections
/// can be drawn live while a center moves. A ring's box is its circle's bounding square; a mark's position is its box center.
enum Rings {
    struct Circle: Equatable, Sendable { var cx: Double; var cy: Double; var r: Double }
    enum Relation: Equatable, Sendable { case two, tangent, separate, contained, coincident }

    static let markSize = 24.0
    static let epsilon = 1e-6

    static func circle(_ o: CanvasObject) -> Circle { Circle(cx: o.x + o.width / 2, cy: o.y + o.height / 2, r: o.width / 2) }
    static func markPoint(_ o: CanvasObject) -> PathPoint { PathPoint(x: o.x + o.width / 2, y: o.y + o.height / 2) }
    static func markBox(_ p: PathPoint, size: Double = markSize) -> Rect { Rect(x: p.x - size / 2, y: p.y - size / 2, width: size, height: size) }

    static func intersect(_ a: Circle, _ b: Circle, tolerance: Double = epsilon) -> (Relation, [PathPoint]) {
        guard a.cx.isFinite, a.cy.isFinite, b.cx.isFinite, b.cy.isFinite, a.r > 0, a.r.isFinite, b.r > 0, b.r.isFinite else { return (.separate, []) }
        let dx = b.cx - a.cx, dy = b.cy - a.cy
        let d = hypot(dx, dy)
        if d <= tolerance && abs(a.r - b.r) <= tolerance { return (.coincident, []) }
        let sum = a.r + b.r, diff = abs(a.r - b.r)
        if d > sum + tolerance { return (.separate, []) }
        if d < diff - tolerance { return (.contained, []) }
        if d <= tolerance { return (.contained, []) }
        let ux = dx / d, uy = dy / d
        if abs(d - sum) <= tolerance || abs(d - diff) <= tolerance {
            let outside = abs(d - sum) <= abs(d - diff)
            let t = outside ? a.r : (a.r >= b.r ? a.r : -a.r)
            return (.tangent, [PathPoint(x: a.cx + ux * t, y: a.cy + uy * t)])
        }
        let scale = max(d, a.r, b.r)
        let ds = d / scale, ra = a.r / scale, rb = b.r / scale
        let alongs = (ds + ((ra - rb) * (ra + rb)) / ds) / 2
        let hs = sqrt(max(0, (ra - alongs) * (ra + alongs)))
        let along = alongs * scale, h = hs * scale
        let mx = a.cx + ux * along, my = a.cy + uy * along
        return (.two, [PathPoint(x: mx - uy * h, y: my + ux * h), PathPoint(x: mx + uy * h, y: my - ux * h)])
    }

    /// Every crossing of every pair of rings (drawn live on the canvas).
    static func pairwise(_ circles: [Circle]) -> [PathPoint] {
        var out: [PathPoint] = []
        for i in circles.indices { for j in circles.indices where j > i { out += intersect(circles[i], circles[j]).1 } }
        return out
    }

    /// Points on every ring (what a correct answer marks), within `tolerance` of each circle.
    static func common(_ circles: [Circle], tolerance: Double = epsilon) -> [PathPoint] {
        guard circles.count >= 2 else { return [] }
        let candidates = intersect(circles[0], circles[1], tolerance: tolerance).1
        return candidates.filter { p in circles.allSatisfy { abs(hypot(p.x - $0.cx, p.y - $0.cy) - $0.r) <= max(tolerance, 1e-6) * 10 } }
    }
}
