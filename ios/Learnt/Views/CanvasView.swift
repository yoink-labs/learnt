import SwiftUI

extension Color {
    /// Tutor-authored ink (web --tutor-ink), light and dark.
    static let tutorInk = Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.48, green: 0.65, blue: 0.97, alpha: 1) : UIColor(red: 0.12, green: 0.29, blue: 0.56, alpha: 1) })
    static let tutorBadge = Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.38, green: 0.6, blue: 0.96, alpha: 0.18) : UIColor(red: 0.89, green: 0.93, blue: 0.98, alpha: 1) })
    static let ringColors: [Color] = [.blue, .orange, .green, .pink, .teal]
}

/// The lesson canvas (S07/S08 on the phone): every object drawn in world coordinates with pan and pinch zoom,
/// tutor-made objects in tutor ink with a "Tutor" tag, tap to select, drag a selected object to move it,
/// edit its label, and a stale-revision conflict that keeps the learner's draft until they choose.
struct CanvasView: View {
    @Bindable var model: CanvasModel
    @State private var drag: DragMode?
    @State private var pinchBase: Viewport?
    @State private var labelDraft = ""
    @State private var size: CGSize = .zero

    enum DragMode: Equatable {
        case pan(start: Viewport)
        case object(id: String, translation: CGSize)
    }

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .top) {
                // Gestures belong to the drawing only, so the overlay buttons never also count as a canvas tap.
                ZStack {
                    Color(.systemBackground)
                    DotGrid(viewport: model.viewport)
                    Canvas { context, _ in draw(&context) }
                        .accessibilityHidden(true)
                    AccessibilityLayer(model: model, offset: dragOffset)
                }
                .contentShape(Rectangle())
                .gesture(dragGesture)
                .simultaneousGesture(pinchGesture(in: geo.size))
                .simultaneousGesture(SpatialTapGesture(count: 2).onEnded { tap in
                    if let hit = hit(at: tap.location) { beginEditing(hit.object) }
                })
                .simultaneousGesture(SpatialTapGesture().onEnded { tap in
                    if model.marking {
                        if let mark = hit(at: tap.location), mark.object.kind == .mark {
                            Task { await model.delete(mark.id) }
                        } else {
                            let p = ViewportMath.screenToWorld(model.viewport, tap.location)
                            Task { await model.placeMark(at: p) }
                        }
                    } else {
                        model.selectedId = hit(at: tap.location)?.id
                    }
                })
                overlays
            }
            .clipped()
            .task {
                size = geo.size
                model.sync()
                if !model.viewLoaded { await model.loadView(screen: geo.size) }
            }
            .onChange(of: geo.size) { _, s in size = s }
        }
        .onChange(of: model.feed.snapshotGeneration) { _, _ in model.sync() }
        .onChange(of: model.feed.state?.sequence) { _, _ in model.sync() }
        .sheet(item: $model.labelEditor) { editor in labelSheet(editor) }
    }

    // MARK: overlays

    @ViewBuilder private var overlays: some View {
        VStack(spacing: 8) {
            if let conflict = model.conflict { ConflictBanner(model: model, conflict: conflict) }
            if let error = model.error {
                Text(error).font(.footnote).padding(8).background(.thinMaterial, in: .rect(cornerRadius: 8))
                    .accessibilityIdentifier("canvas-error")
            }
            Spacer()
            HStack {
                if let selected = model.selected {
                    SelectionBar(object: selected, conflicted: model.state.conflicts[selected.id] != nil,
                                 onEdit: { beginEditing(selected) },
                                 onDelete: { Task { await model.delete(selected.id) } })
                }
                Spacer()
                Button {
                    if let b = CanvasGeometry.contentBounds(model.placed) {
                        withAnimation(.snappy) { model.viewport = ViewportMath.fit(b, screen: size) }
                        model.viewportChanged()
                    }
                } label: { Image(systemName: "arrow.up.left.and.arrow.down.right").padding(10) }
                .background(.thinMaterial, in: .circle)
                .accessibilityLabel("Fit the canvas")
                .accessibilityIdentifier("canvas-fit")
            }
            .padding(.horizontal).padding(.bottom, 8)
        }
        .padding(.top, 8)
        if model.placed.isEmpty {
            Text("Nothing on the canvas yet. The tutor draws here, and you can add notes.")
                .font(.footnote).foregroundStyle(.secondary).padding(.top, 80).allowsHitTesting(false)
        }
    }

    private func beginEditing(_ o: CanvasObject) {
        guard o.kind != .pen, o.kind != .mark else { return }
        model.selectedId = o.id
        labelDraft = model.state.conflicts[o.id]?.draft.text ?? o.text
        model.labelEditor = .init(object: o, baseRevision: model.state.objects[o.id]?.revision)
    }

    private func labelSheet(_ editor: CanvasModel.LabelEditor) -> some View {
        let object = editor.object
        return
        NavigationStack {
            Form {
                HStack(alignment: .top) {
                    TextField("Label", text: $labelDraft, axis: .vertical)
                        .lineLimit(1...6)
                        .accessibilityIdentifier("label-field")
                    if !labelDraft.isEmpty {
                        Button { labelDraft = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.tertiary) }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Clear label")
                            .accessibilityIdentifier("label-clear")
                    }
                }
                if object.tutorAuthored { Text("The tutor made this object. Your edit is recorded as yours.").font(.footnote).foregroundStyle(.secondary) }
            }
            .navigationTitle("Edit label")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { model.labelEditor = nil } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        let text = labelDraft
                        let base = editor.baseRevision
                        model.labelEditor = nil
                        Task { await model.relabel(object.id, text: text, base: base) }
                    }
                    .accessibilityIdentifier("label-save")
                }
            }
        }
        .presentationDetents([.medium])
    }

    // MARK: gestures

    private var dragOffset: (id: String, dx: Double, dy: Double)? {
        guard case .object(let id, let t)? = drag else { return nil }
        return (id, t.width / model.viewport.zoom, t.height / model.viewport.zoom)
    }

    private func hit(at p: CGPoint) -> PlacedObject? {
        CanvasGeometry.hit(model.placed, at: ViewportMath.screenToWorld(model.viewport, p), tolerance: 10 / model.viewport.zoom)
    }

    private var dragGesture: some Gesture {
        DragGesture(minimumDistance: 6)
            .onChanged { value in
                if drag == nil {
                    // A ring's center drags the ring; the selected object drags itself; anything else pans.
                    if let ring = model.ringCenter(near: value.startLocation) { drag = .object(id: ring.id, translation: .zero) }
                    else if let id = model.selectedId, hit(at: value.startLocation)?.id == id { drag = .object(id: id, translation: .zero) }
                    else { drag = .pan(start: model.viewport) }
                }
                switch drag {
                case .pan(let start):
                    model.viewport = ViewportMath.panBy(start, dx: value.translation.width, dy: value.translation.height)
                case .object(let id, _):
                    drag = .object(id: id, translation: value.translation)
                case nil: break
                }
            }
            .onEnded { value in
                defer { drag = nil }
                switch drag {
                case .pan: model.viewportChanged()
                case .object(let id, _):
                    let z = model.viewport.zoom
                    Task { await model.move(id, by: (value.translation.width / z).rounded(), (value.translation.height / z).rounded()) }
                case nil: break
                }
            }
    }

    private func pinchGesture(in size: CGSize) -> some Gesture {
        MagnifyGesture()
            .onChanged { value in
                let base = pinchBase ?? model.viewport
                if pinchBase == nil { pinchBase = base }
                let anchor = CGPoint(x: value.startAnchor.x * size.width, y: value.startAnchor.y * size.height)
                model.viewport = ViewportMath.zoomAt(base, factor: value.magnification, at: anchor)
            }
            .onEnded { _ in
                pinchBase = nil
                model.viewportChanged()
            }
    }

    // MARK: drawing

    private func draw(_ context: inout GraphicsContext) {
        CanvasPainter(placed: model.placed, viewport: model.viewport, selectedId: model.selectedId,
                      pendingIds: Set(model.state.pending.map(\.objectId)), conflictIds: Set(model.state.conflicts.keys),
                      images: model.images, offset: dragOffset, graded: model.gradedMarks).draw(&context)
    }
}

/// Draws placed objects in world coordinates for a viewport. Shared by the live canvas and the read-only view of a
/// submitted attempt's canvas version.
struct CanvasPainter {
    var placed: [PlacedObject]
    var viewport: Viewport
    var selectedId: String? = nil
    var pendingIds: Set<String> = []
    var conflictIds: Set<String> = []
    var images: [String: UIImage] = [:]
    var offset: (id: String, dx: Double, dy: Double)? = nil
    /// Graded marks: green within tolerance, red not.
    var graded: [String: Bool] = [:]

    func draw(_ context: inout GraphicsContext) {
        let v = viewport
        var ringIndex = 0
        let offset = offset
        var drawnRings: [CanvasObject] = []
        for var item in placed {
            if let offset, offset.id == item.id {
                item.object.x += offset.dx
                item.object.y += offset.dy
                if let (a, b) = item.ends {
                    item.ends = (PathPoint(x: a.x + offset.dx, y: a.y + offset.dy), PathPoint(x: b.x + offset.dx, y: b.y + offset.dy))
                }
            }
            let o = item.object
            var ctx = context
            ctx.translateBy(x: -v.x * v.zoom, y: -v.y * v.zoom)
            ctx.scaleBy(x: v.zoom, y: v.zoom)
            let ink: Color = o.tutorAuthored ? .tutorInk : .primary
            let rect = o.geometry.cgRect
            let line = 1.5 / v.zoom * max(1, v.zoom)
            let pending = pendingIds.contains(o.id)
            if pending { ctx.opacity = 0.6 }
            switch o.kind {
            case .rect:
                ctx.fill(Path(roundedRect: rect, cornerRadius: 6), with: .color(o.tutorAuthored ? .tutorBadge : Color(.secondarySystemBackground)))
                ctx.stroke(Path(roundedRect: rect, cornerRadius: 6), with: .color(ink), lineWidth: line)
                drawLabel(&ctx, o, in: rect.insetBy(dx: 6, dy: 4), ink: ink)
            case .ellipse:
                ctx.fill(Path(ellipseIn: rect), with: .color(o.tutorAuthored ? .tutorBadge : Color(.secondarySystemBackground)))
                ctx.stroke(Path(ellipseIn: rect), with: .color(ink), lineWidth: line)
                drawLabel(&ctx, o, in: rect.insetBy(dx: rect.width * 0.15, dy: rect.height * 0.15), ink: ink, centered: true)
            case .text:
                if o.tutorAuthored { ctx.fill(Path(roundedRect: rect, cornerRadius: 4), with: .color(.tutorBadge)) }
                drawLabel(&ctx, o, in: rect, ink: ink)
            case .arrow:
                if let (a, b) = item.ends { drawArrow(&ctx, from: a, to: b, ink: ink, width: line) }
                if !o.text.isEmpty, let (a, b) = item.ends {
                    let mid = CGPoint(x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - 10)
                    ctx.draw(Text(o.text).font(.system(size: 13)).foregroundStyle(ink), at: mid)
                }
            case .pen:
                var path = Path()
                let pts = (o.points ?? []).map { CGPoint(x: o.x + $0.x, y: o.y + $0.y) }
                if let first = pts.first { path.move(to: first); for p in pts.dropFirst() { path.addLine(to: p) } }
                ctx.stroke(path, with: .color(ink), style: StrokeStyle(lineWidth: 2.5, lineCap: .round, lineJoin: .round))
            case .ring:
                drawnRings.append(o)
                let color = Color.ringColors[ringIndex % Color.ringColors.count]
                ringIndex += 1
                ctx.stroke(Path(ellipseIn: rect), with: .color(color), lineWidth: 2 / v.zoom * max(1, v.zoom))
                let c = o.geometry.center
                ctx.fill(Path(ellipseIn: CGRect(x: c.x - 4, y: c.y - 4, width: 8, height: 8)), with: .color(color))
                if !o.text.isEmpty {
                    ctx.draw(Text(o.text).font(.system(size: 13, weight: .medium)).foregroundStyle(color), at: CGPoint(x: c.x, y: c.y - 14))
                }
            case .mark:
                let c = o.geometry.center
                let r = min(o.width, o.height) / 2
                let markColor: Color = graded[o.id].map { $0 ? .green : .red } ?? .purple
                ctx.stroke(Path(ellipseIn: CGRect(x: c.x - r, y: c.y - r, width: 2 * r, height: 2 * r)), with: .color(markColor), lineWidth: 2)
                var cross = Path()
                cross.move(to: CGPoint(x: c.x - r, y: c.y)); cross.addLine(to: CGPoint(x: c.x + r, y: c.y))
                cross.move(to: CGPoint(x: c.x, y: c.y - r)); cross.addLine(to: CGPoint(x: c.x, y: c.y + r))
                ctx.stroke(cross, with: .color(markColor), lineWidth: 1.5)
            case .image:
                if let hash = o.assetHash, let image = images[hash] {
                    ctx.draw(Image(uiImage: image), in: rect)
                } else {
                    ctx.fill(Path(rect), with: .color(Color(.tertiarySystemFill)))
                    ctx.draw(Text("Photo").font(.caption).foregroundStyle(.secondary), at: CGPoint(x: rect.midX, y: rect.midY))
                }
                ctx.stroke(Path(rect), with: .color(Color(.separator)), lineWidth: 1 / v.zoom)
            }
            if o.tutorAuthored, o.kind != .mark {
                let b = item.bounds
                let tag = ctx.resolve(Text("Tutor").font(.system(size: 9, weight: .semibold)).foregroundStyle(Color.tutorInk))
                if o.kind == .ring {
                    ctx.draw(tag, at: CGPoint(x: b.center.x, y: b.center.y + 8), anchor: .top)
                } else {
                    ctx.draw(tag, at: CGPoint(x: b.x + b.width, y: b.y - 2), anchor: .bottomTrailing)
                }
            }
            if o.id == selectedId {
                let b = item.bounds.cgRect.insetBy(dx: -6 / v.zoom, dy: -6 / v.zoom)
                ctx.stroke(Path(roundedRect: b, cornerRadius: 4 / v.zoom), with: .color(.accentColor),
                           style: StrokeStyle(lineWidth: 2 / v.zoom, dash: [6 / v.zoom, 4 / v.zoom]))
            }
            if conflictIds.contains(o.id) {
                let b = item.bounds
                ctx.draw(Text("⚠︎").font(.system(size: 16)).foregroundStyle(.orange), at: CGPoint(x: b.x - 4, y: b.y - 4))
            }
        }
        if drawnRings.count >= 2 { drawIntersections(&context, rings: drawnRings) }
    }

    private func drawLabel(_ ctx: inout GraphicsContext, _ o: CanvasObject, in rect: CGRect, ink: Color, centered: Bool = false) {
        guard !o.text.isEmpty else { return }
        let text = ctx.resolve(Text(o.text).font(.system(size: 15)).foregroundStyle(ink))
        if centered { ctx.draw(text, in: rect.insetBy(dx: 0, dy: max(0, (rect.height - 20) / 2))) } else { ctx.draw(text, in: rect) }
    }

    private func drawArrow(_ ctx: inout GraphicsContext, from a: PathPoint, to b: PathPoint, ink: Color, width: Double) {
        var path = Path()
        path.move(to: CGPoint(x: a.x, y: a.y))
        path.addLine(to: CGPoint(x: b.x, y: b.y))
        ctx.stroke(path, with: .color(ink), lineWidth: width)
        let angle = atan2(b.y - a.y, b.x - a.x)
        let head = 10.0
        var tip = Path()
        tip.move(to: CGPoint(x: b.x, y: b.y))
        tip.addLine(to: CGPoint(x: b.x - head * cos(angle - .pi / 7), y: b.y - head * sin(angle - .pi / 7)))
        tip.addLine(to: CGPoint(x: b.x - head * cos(angle + .pi / 7), y: b.y - head * sin(angle + .pi / 7)))
        tip.closeSubpath()
        ctx.fill(tip, with: .color(ink))
    }

    /// Where the rings cross, live while a center moves.
    func drawIntersections(_ ctx: inout GraphicsContext, rings: [CanvasObject]) {
        let v = viewport
        for p in Rings.pairwise(rings.map(Rings.circle)) {
            let s = ViewportMath.worldToScreen(v, p)
            ctx.stroke(Path(ellipseIn: CGRect(x: s.x - 5, y: s.y - 5, width: 10, height: 10)), with: .color(.secondary), lineWidth: 1.5)
        }
    }
}

/// The world's dot grid, so panning and zooming read as movement on an empty canvas.
private struct DotGrid: View {
    let viewport: Viewport
    var body: some View {
        Canvas { ctx, size in
            let step = 24.0 * viewport.zoom
            guard step >= 6 else { return }
            let ox = (-viewport.x * viewport.zoom).truncatingRemainder(dividingBy: step)
            let oy = (-viewport.y * viewport.zoom).truncatingRemainder(dividingBy: step)
            var path = Path()
            var x = ox < 0 ? ox + step : ox
            while x < size.width {
                var y = oy < 0 ? oy + step : oy
                while y < size.height { path.addEllipse(in: CGRect(x: x - 1, y: y - 1, width: 2, height: 2)); y += step }
                x += step
            }
            ctx.fill(path, with: .color(Color(.systemGray4)))
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// One accessibility element per object at its screen position (SwiftUI Canvas has none), so VoiceOver and UI tests
/// can find, select and act on objects.
private struct AccessibilityLayer: View {
    let model: CanvasModel
    let offset: (id: String, dx: Double, dy: Double)?

    var body: some View {
        ZStack(alignment: .topLeading) {
            ForEach(model.placed) { item in
                let b = item.bounds
                let p = ViewportMath.worldToScreen(model.viewport, PathPoint(x: b.x, y: b.y))
                Rectangle().fill(Color.white.opacity(0.001))
                    .frame(width: max(24, b.width * model.viewport.zoom), height: max(24, b.height * model.viewport.zoom))
                    .position(x: p.x + max(24, b.width * model.viewport.zoom) / 2, y: p.y + max(24, b.height * model.viewport.zoom) / 2)
                    .accessibilityElement()
                    .accessibilityLabel(describe(item.object))
                    .accessibilityAddTraits(item.id == model.selectedId ? [.isButton, .isSelected] : .isButton)
                    .accessibilityIdentifier("canvas-object-\(item.id)")
                    .accessibilityAction { model.selectedId = item.id }
                    .allowsHitTesting(false)
            }
            ForEach(Array(crossings.enumerated()), id: \.offset) { i, c in
                let p = ViewportMath.worldToScreen(model.viewport, c.point)
                Rectangle().fill(Color.white.opacity(0.001))
                    .frame(width: 24, height: 24)
                    .position(x: p.x, y: p.y)
                    .accessibilityElement()
                    .accessibilityLabel("\(c.names) cross here")
                    .accessibilityHint(model.marking ? "Double-tap to place a candidate mark" : "")
                    .accessibilityIdentifier("ring-crossing-\(i)")
                    .accessibilityAction { Task { await model.placeMark(at: c.point) } }
                    .allowsHitTesting(false)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    /// Every pairwise ring crossing, named by its rings.
    private var crossings: [(point: PathPoint, names: String)] {
        let rings = model.placed.map(\.object).filter { $0.kind == .ring }
        var out: [(PathPoint, String)] = []
        for i in rings.indices {
            for j in rings.indices where j > i {
                let name = { (o: CanvasObject) in o.text.isEmpty ? "A ring" : o.text }
                for p in Rings.intersect(Rings.circle(rings[i]), Rings.circle(rings[j])).1 {
                    out.append((p, "\(name(rings[i])) and \(name(rings[j]))"))
                }
            }
        }
        return out
    }

    private func describe(_ o: CanvasObject) -> String {
        let name = switch o.kind {
        case .text: "Note"
        case .rect: "Box"
        case .ellipse: "Ellipse"
        case .arrow: "Arrow"
        case .pen: "Stroke"
        case .ring: "Ring"
        case .mark: "Candidate mark"
        case .image: "Photo"
        }
        var parts = [name]
        if !o.text.isEmpty { parts.append("“\(o.text)”") }
        if o.createdBy == .tutor { parts.append("made by the tutor") }
        if o.kind == .ring { parts.append("radius \(Int(o.width / 2))") }
        return parts.joined(separator: ", ")
    }
}

private struct SelectionBar: View {
    let object: CanvasObject
    let conflicted: Bool
    var onEdit: () -> Void
    var onDelete: () -> Void

    var body: some View {
        HStack(spacing: 4) {
            if object.kind != .pen, object.kind != .mark {
                Button("Edit label", systemImage: "character.cursor.ibeam", action: onEdit)
                    .accessibilityIdentifier("canvas-edit-label")
            }
            Button("Delete", systemImage: "trash", role: .destructive, action: onDelete)
                .accessibilityIdentifier("canvas-delete")
        }
        .labelStyle(.iconOnly)
        .buttonStyle(.bordered)
        .padding(6)
        .background(.thinMaterial, in: .capsule)
    }
}

/// A stale-revision conflict: the learner's draft is kept next to what the host has now.
private struct ConflictBanner: View {
    let model: CanvasModel
    let conflict: CanvasState.Conflict

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label("This changed on another device before your edit arrived.", systemImage: "exclamationmark.triangle")
                .font(.footnote.weight(.semibold))
            if let draft = conflict.draft.text {
                Text("Yours: “\(draft)” · Now: “\(conflict.current.text)”").font(.footnote).foregroundStyle(.secondary)
            } else if conflict.draft.x != nil || conflict.draft.y != nil {
                Text("Your move is kept. It now sits at revision \(conflict.current.revision).").font(.footnote).foregroundStyle(.secondary)
            }
            HStack {
                Button("Apply mine") { Task { await model.reapplyConflict(conflict.objectId) } }
                    .buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("conflict-apply")
                Button("Keep theirs") { model.discardConflict(conflict.objectId) }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("conflict-discard")
            }
            .controlSize(.small)
        }
        .padding(10)
        .background(.regularMaterial, in: .rect(cornerRadius: 12))
        .padding(.horizontal)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("conflict-banner")
    }
}
