import CoreText
import UIKit

/// A typeset equation: filled outlines in a y-down coordinate space whose origin is the left end of the baseline.
struct MathRendering: @unchecked Sendable { // immutable CGPaths are safe to share
    /// Each glyph, rule and radical as its own filled outline.
    let paths: [CGPath]
    /// Everything drawn, padded slightly; `minY` is negative (above the baseline).
    let bounds: CGRect

    var size: CGSize { bounds.size }
    /// Distance from the top edge to the baseline (for SwiftUI baseline alignment).
    var baselineFromTop: CGFloat { -bounds.minY }
    /// How far the drawing hangs below the baseline (for `Text(Image).baselineOffset(-depth)`).
    var depthBelowBaseline: CGFloat { bounds.maxY }
}

/// Typesets LaTeX, or nil when it uses something unsupported (the caller shows the source instead).
func typesetMath(_ latex: String, display: Bool, fontSize: CGFloat) -> MathRendering? {
    let parsed = parseLaTeX(latex)
    guard parsed.isSupported else { return nil }
    return typesetMath(parsed.node, display: display, fontSize: fontSize)
}

func typesetMath(_ node: MathNode, display: Bool, fontSize: CGFloat) -> MathRendering {
    let typesetter = MathTypesetter(fontSize: fontSize)
    let box = typesetter.layout(node, style: display ? .display : .text)
    var bounds = CGRect(x: 0, y: -box.ascent, width: box.width, height: box.ascent + box.descent)
    for path in box.paths where !path.isEmpty {
        bounds = bounds.union(path.boundingBoxOfPath)
    }
    if bounds.height < 1 {
        bounds = CGRect(x: 0, y: -fontSize * 0.7, width: max(bounds.width, 1), height: fontSize * 0.9)
    }
    return MathRendering(paths: box.paths, bounds: bounds.insetBy(dx: -1, dy: -1).integral)
}

enum MathStyle: Equatable {
    case display, text, script, scriptScript

    var scale: CGFloat {
        switch self {
        case .display, .text: 1
        case .script: 0.7
        case .scriptScript: 0.5
        }
    }
    var isScript: Bool { self == .script || self == .scriptScript }
    var superscript: MathStyle {
        switch self {
        case .display, .text: .script
        case .script, .scriptScript: .scriptScript
        }
    }
    /// Numerator and denominator style for a fraction set in this style.
    var fractionPart: MathStyle {
        switch self {
        case .display: .text
        case .text: .script
        case .script, .scriptScript: .scriptScript
        }
    }
}

struct MathBox {
    var width: CGFloat = 0
    var ascent: CGFloat = 0
    var descent: CGFloat = 0
    var paths: [CGPath] = []

    /// Draws `other` with its baseline origin at (x, y) in this box's coordinates (does not change metrics).
    mutating func place(_ other: MathBox, x: CGFloat, y: CGFloat) {
        var transform = CGAffineTransform(translationX: x, y: y)
        for path in other.paths {
            if let moved = path.copy(using: &transform) { paths.append(moved) }
        }
    }

    /// Appends `other` to the right, shifted down by `shift`, growing the metrics.
    mutating func append(_ other: MathBox, shift: CGFloat = 0) {
        place(other, x: width, y: shift)
        width += other.width
        ascent = max(ascent, other.ascent - shift)
        descent = max(descent, other.descent + shift)
    }

    var clamped: MathBox {
        var box = self
        box.ascent = max(ascent, 0)
        box.descent = max(descent, 0)
        return box
    }
}

final class MathTypesetter {
    private enum SpacingClass: Int { case ord, op, bin, rel, open, close, punct, inner }

    /// TeX inter-atom spacing in mu: 1 thin, 2 medium, 3 thick; negative = only outside scripts.
    private static let spacing: [[Int]] = [
        // ord  op  bin  rel open close punct inner
        [0, 1, -2, -3, 0, 0, 0, -1],     // ord
        [1, 1, 0, -3, 0, 0, 0, -1],      // op
        [-2, -2, 0, 0, -2, 0, 0, -2],    // bin
        [-3, -3, 0, 0, -3, 0, 0, -3],    // rel
        [0, 0, 0, 0, 0, 0, 0, 0],        // open
        [0, 1, -2, -3, 0, 0, 0, -1],     // close
        [-1, -1, 0, -1, -1, -1, -1, -1], // punct
        [-1, 1, -2, -3, -1, 0, -1, -1],  // inner
    ]
    private static let limitOperators: Set<String> = ["∑", "∏", "∐", "⋃", "⋂", "⨁", "⨂"]
    private static let integrals: Set<String> = ["∫", "∬", "∭", "∮"]

    let baseSize: CGFloat
    private var fonts: [String: CTFont] = [:]
    private var axes: [CGFloat: CGFloat] = [:]

    init(fontSize: CGFloat) {
        baseSize = max(fontSize, 1)
    }

    // MARK: Fonts and glyphs

    func font(size: CGFloat, italic: Bool = false, bold: Bool = false) -> CTFont {
        let key = "\(size)|\(italic)|\(bold)"
        if let cached = fonts[key] { return cached }
        let base = UIFont.systemFont(ofSize: size).fontDescriptor
        let serif = base.withDesign(.serif) ?? base
        var traits: UIFontDescriptor.SymbolicTraits = []
        if italic { traits.insert(.traitItalic) }
        if bold { traits.insert(.traitBold) }
        let descriptor = serif.withSymbolicTraits(traits) ?? serif
        let font = UIFont(descriptor: descriptor, size: size) as CTFont
        fonts[key] = font
        return font
    }

    private func size(_ style: MathStyle) -> CGFloat { baseSize * style.scale }

    private func rule(_ style: MathStyle) -> CGFloat { max(size(style) * 0.05, 0.6) }

    /// Height of the math axis (the middle of `+`), where fraction bars sit.
    private func axis(_ style: MathStyle) -> CGFloat {
        let s = size(style)
        if let cached = axes[s] { return cached }
        let plus = glyphs("+", font: font(size: s))
        let value = plus.paths.isEmpty ? s * 0.25 : (plus.ascent - plus.descent) / 2
        axes[s] = value
        return value
    }

    /// Outlines of a string set in one line; ascent/descent are the ink extent (descent may be negative).
    func glyphs(_ string: String, font: CTFont) -> MathBox {
        let attributed = NSAttributedString(string: string, attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font])
        let line = CTLineCreateWithAttributedString(attributed)
        var box = MathBox()
        box.width = CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
        let combined = CGMutablePath()
        for run in (CTLineGetGlyphRuns(line) as? [CTRun]) ?? [] {
            let count = CTRunGetGlyphCount(run)
            guard count > 0 else { continue }
            let attributes = CTRunGetAttributes(run) as NSDictionary
            let runFont = attributes[kCTFontAttributeName as String].map { $0 as! CTFont } ?? font
            var glyphs = [CGGlyph](repeating: 0, count: count)
            var positions = [CGPoint](repeating: .zero, count: count)
            CTRunGetGlyphs(run, CFRange(location: 0, length: 0), &glyphs)
            CTRunGetPositions(run, CFRange(location: 0, length: 0), &positions)
            for index in 0..<count {
                var flip = CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: positions[index].x, ty: -positions[index].y)
                if let outline = CTFontCreatePathForGlyph(runFont, glyphs[index], &flip) {
                    combined.addPath(outline)
                }
            }
        }
        if !combined.isEmpty {
            let ink = combined.boundingBoxOfPath
            box.ascent = -ink.minY
            box.descent = ink.maxY
            box.paths = [combined]
        }
        return box
    }

    private func rect(_ r: CGRect) -> CGPath { CGPath(rect: r, transform: nil) }

    // MARK: Layout

    func layout(_ node: MathNode, style: MathStyle) -> MathBox {
        switch node {
        case .row(let children):
            return layoutRow(children, style: style)
        case .symbol(let s, let kind):
            if kind == .largeOperator { return largeOperator(s, style: style) }
            return glyphs(s, font: font(size: size(style), italic: kind == .variable)).clamped
        case .function(let name, _):
            return glyphs(name, font: font(size: size(style))).clamped
        case .text(let s, let textFont):
            return glyphs(s, font: font(size: size(style), italic: textFont == .italic, bold: textFont == .bold)).clamped
        case .space(let em):
            return MathBox(width: CGFloat(em) * size(style))
        case .scripts(let base, let sup, let sub):
            return scripts(base: base, sup: sup, sub: sub, style: style)
        case .fraction(let numerator, let denominator, let fractionStyle):
            return fraction(numerator, denominator, fractionStyle, style: style)
        case .radical(let body, let index):
            return radical(body, index: index, style: style)
        case .delimited(let left, let body, let right):
            return delimited(left, layout(body, style: style), right, style: style)
        case .accent(let accent, let body):
            return self.accent(accent, body, style: style)
        }
    }

    private func spacingClass(_ node: MathNode) -> SpacingClass? {
        switch node {
        case .symbol(_, let kind):
            switch kind {
            case .variable, .number, .ordinary: return .ord
            case .largeOperator: return .op
            case .binary: return .bin
            case .relation: return .rel
            case .open: return .open
            case .close: return .close
            case .punctuation: return .punct
            }
        case .function: return .op
        case .scripts(let base, _, _): return spacingClass(base) ?? .ord
        case .delimited: return .inner
        case .space: return nil
        default: return .ord
        }
    }

    private func layoutRow(_ children: [MathNode], style: MathStyle) -> MathBox {
        var classes = children.map(spacingClass)
        // A binary operator with nothing to its left (or after another operator) is unary, e.g. −x.
        var previous: SpacingClass?
        for index in classes.indices {
            guard let current = classes[index] else { continue }
            if current == .bin {
                let next = classes[(index + 1)...].compactMap { $0 }.first
                if previous == nil || [.bin, .op, .rel, .open, .punct].contains(previous!)
                    || next == nil || [.rel, .close, .punct].contains(next!) {
                    classes[index] = .ord
                }
            }
            previous = classes[index]
        }
        let mu = size(style) / 18
        var box = MathBox()
        var left: SpacingClass?
        for (child, cls) in zip(children, classes) {
            if let cls, let left {
                let amount = Self.spacing[left.rawValue][cls.rawValue]
                if amount > 0 || (amount < 0 && !style.isScript) {
                    box.width += CGFloat([0, 3, 4, 5][abs(amount)]) * mu
                }
            }
            box.append(layout(child, style: style))
            if let cls { left = cls }
        }
        return box
    }

    private func largeOperator(_ s: String, style: MathStyle) -> MathBox {
        let integral = Self.integrals.contains(s)
        let factor: CGFloat = style == .display ? (integral ? 1.75 : 1.4) : (integral ? 1.2 : 1.05)
        let glyph = glyphs(s, font: font(size: size(style) * factor))
        let center = (glyph.descent - glyph.ascent) / 2
        let shift = -axis(style) - center
        var box = MathBox(width: glyph.width)
        box.place(glyph, x: 0, y: shift)
        box.ascent = glyph.ascent - shift
        box.descent = glyph.descent + shift
        if integral { box.width += size(style) * 0.08 }
        return box
    }

    private func takesLimits(_ base: MathNode, style: MathStyle) -> Bool {
        guard style == .display else { return false }
        switch base {
        case .symbol(let s, .largeOperator): return Self.limitOperators.contains(s)
        case .function(_, let limits): return limits
        default: return false
        }
    }

    private func scripts(base: MathNode, sup: MathNode?, sub: MathNode?, style: MathStyle) -> MathBox {
        let baseBox = layout(base, style: style)
        let scriptStyle = style.superscript
        let supBox = sup.map { layout($0, style: scriptStyle) }
        let subBox = sub.map { layout($0, style: scriptStyle) }
        let s = size(style)

        if takesLimits(base, style: style) {
            let gap = s * 0.12
            let width = max(baseBox.width, supBox?.width ?? 0, subBox?.width ?? 0)
            var box = MathBox(width: width, ascent: baseBox.ascent, descent: baseBox.descent)
            box.place(baseBox, x: (width - baseBox.width) / 2, y: 0)
            if let supBox {
                let y = -(baseBox.ascent + gap + supBox.descent)
                box.place(supBox, x: (width - supBox.width) / 2, y: y)
                box.ascent = supBox.ascent - y
            }
            if let subBox {
                let y = baseBox.descent + gap + subBox.ascent
                box.place(subBox, x: (width - subBox.width) / 2, y: y)
                box.descent = subBox.descent + y
            }
            return box
        }

        let isCharacter: Bool = if case .symbol(_, let kind) = base, kind != .largeOperator { true } else { false }
        let isIntegral: Bool = if case .symbol(let op, .largeOperator) = base { Self.integrals.contains(op) } else { false }
        var up = isCharacter ? s * 0.42 : max(s * 0.42, baseBox.ascent - s * (isIntegral ? 0.45 : 0.28))
        var down = isCharacter ? s * (sup == nil ? 0.18 : 0.26)
            : max(s * (sup == nil ? 0.18 : 0.26), baseBox.descent - (isIntegral ? s * 0.3 : -s * 0.06))
        if let supBox { up = max(up, supBox.descent + s * 0.12) }
        if let subBox { down = max(down, subBox.ascent - s * 0.36) }
        if let supBox, let subBox {
            let gap = (up - supBox.descent) - (subBox.ascent - down)
            if gap < s * 0.1 { down += s * 0.1 - gap }
        }
        var box = baseBox
        // Superscripts clear the ink of a slanted base (x², ∫¹); subscripts tuck under an integral's slant.
        let inkRight = baseBox.paths.reduce(baseBox.width) { max($0, $1.boundingBoxOfPath.maxX) }
        let italicKern: CGFloat = max(0, inkRight - baseBox.width) + (inkRight > baseBox.width ? s * 0.03 : 0)
        let x = baseBox.width
        let subX = isIntegral ? x - (style == .display ? s * 0.32 : s * 0.15) : x
        var right = x
        if let supBox {
            box.place(supBox, x: x + italicKern, y: -up)
            box.ascent = max(box.ascent, supBox.ascent + up)
            box.descent = max(box.descent, supBox.descent - up)
            right = max(right, x + italicKern + supBox.width)
        }
        if let subBox {
            box.place(subBox, x: subX, y: down)
            box.ascent = max(box.ascent, subBox.ascent - down)
            box.descent = max(box.descent, subBox.descent + down)
            right = max(right, subX + subBox.width)
        }
        box.width = right + s * 0.05
        return box
    }

    private func fraction(_ numerator: MathNode, _ denominator: MathNode, _ fractionStyle: MathFractionStyle, style: MathStyle) -> MathBox {
        let setIn: MathStyle = switch fractionStyle {
        case .display: style.isScript ? style : .display
        case .text: style == .display ? .text : style
        case .auto, .binomial: style
        }
        let partStyle = setIn.fractionPart
        let top = layout(numerator, style: partStyle)
        let bottom = layout(denominator, style: partStyle)
        let s = size(setIn)
        let thickness = fractionStyle == .binomial ? 0 : rule(style)
        let gap = s * (setIn == .display ? 0.16 : 0.1) + (fractionStyle == .binomial ? s * 0.08 : 0)
        let pad = s * 0.1
        let width = max(top.width, bottom.width) + 2 * pad
        let axisHeight = axis(style)
        let numeratorY = -axisHeight - thickness / 2 - gap - top.descent
        let denominatorY = -axisHeight + thickness / 2 + gap + bottom.ascent
        var box = MathBox(width: width, ascent: top.ascent - numeratorY, descent: bottom.descent + denominatorY)
        box.place(top, x: (width - top.width) / 2, y: numeratorY)
        box.place(bottom, x: (width - bottom.width) / 2, y: denominatorY)
        if thickness > 0 {
            box.paths.append(rect(CGRect(x: pad * 0.4, y: -axisHeight - thickness / 2, width: width - pad * 0.8, height: thickness)))
        }
        if fractionStyle == .binomial { return delimited("(", box, ")", style: style) }
        // Thin space around a fraction so it does not touch its neighbours.
        var spaced = MathBox(width: s * 0.06)
        spaced.append(box)
        spaced.width += s * 0.06
        return spaced
    }

    private func radical(_ body: MathNode, index: MathNode?, style: MathStyle) -> MathBox {
        let content = layout(body, style: style)
        let s = size(style)
        let thickness = rule(style)
        let gap = s * (style == .display ? 0.16 : 0.12)
        let top = -(max(content.ascent, s * 0.5) + gap + thickness / 2)
        let bottom = max(content.descent, s * 0.08) + s * 0.04
        let height = bottom - top
        let signWidth = min(s * 0.42 + height * 0.08, s * 0.9)

        var offset: CGFloat = 0
        var indexBox: MathBox?
        if let index {
            let box = layout(index, style: .scriptScript)
            offset = max(0, box.width - signWidth * 0.45)
            indexBox = box
        }
        let barEnd = offset + signWidth + content.width + s * 0.06
        let sign = CGMutablePath()
        sign.move(to: CGPoint(x: offset + s * 0.02, y: top + height * 0.6))
        sign.addLine(to: CGPoint(x: offset + signWidth * 0.24, y: top + height * 0.52))
        sign.addLine(to: CGPoint(x: offset + signWidth * 0.54, y: bottom - thickness / 2))
        sign.addLine(to: CGPoint(x: offset + signWidth, y: top))
        sign.addLine(to: CGPoint(x: barEnd, y: top))
        let stroked = sign.copy(strokingWithWidth: thickness, lineCap: .butt, lineJoin: .round, miterLimit: 4)

        var box = MathBox(width: barEnd + s * 0.04, ascent: -top + thickness / 2, descent: bottom)
        box.paths.append(stroked)
        box.place(content, x: offset + signWidth, y: 0)
        if let indexBox {
            let y = top + height * 0.5 - indexBox.descent - s * 0.04
            box.place(indexBox, x: max(0, offset + signWidth * 0.45 - indexBox.width), y: y)
            box.ascent = max(box.ascent, indexBox.ascent - y)
        }
        return box
    }

    /// One stretchy delimiter, centred on the math axis and at least `height` tall.
    private func delimiter(_ glyph: String, height: CGFloat, style: MathStyle) -> MathBox {
        let s = size(style)
        guard !glyph.isEmpty else { return MathBox(width: s * 0.07) }
        let raw = glyphs(glyph, font: font(size: s))
        let inkHeight = raw.ascent + raw.descent
        guard inkHeight > 0 else { return raw.clamped }
        let stretch = max(1, height / inkHeight)
        let widen = min(1 + (stretch - 1) * 0.2, 1.6)
        let center = (raw.descent - raw.ascent) * stretch / 2
        let shift = -axis(style) - center
        var transform = CGAffineTransform(translationX: 0, y: shift).scaledBy(x: widen, y: stretch)
        var box = MathBox(width: raw.width * widen, ascent: raw.ascent * stretch - shift, descent: raw.descent * stretch + shift)
        box.paths = raw.paths.compactMap { $0.copy(using: &transform) }
        return box
    }

    private func delimited(_ left: String, _ content: MathBox, _ right: String, style: MathStyle) -> MathBox {
        let axisHeight = axis(style)
        let half = max(content.ascent - axisHeight, content.descent + axisHeight)
        let height = 2 * half + size(style) * 0.1
        var box = delimiter(left, height: height, style: style)
        box.append(content)
        box.append(delimiter(right, height: height, style: style))
        return box
    }

    private func accent(_ accent: MathAccent, _ body: MathNode, style: MathStyle) -> MathBox {
        let base = layout(body, style: style)
        let s = size(style)
        let skew: CGFloat = if case .symbol(_, .variable) = body { s * 0.06 } else { 0 }
        let gap = s * 0.08
        var box = base
        switch accent {
        case .bar, .overline:
            let thickness = rule(style)
            let inset = accent == .bar ? base.width * 0.08 : 0
            let y = -(max(base.ascent, s * 0.45) + gap + thickness)
            box.paths.append(rect(CGRect(x: inset + skew, y: y, width: max(base.width - 2 * inset, s * 0.3), height: thickness)))
            box.ascent = -y
            return box
        case .hat, .tilde, .dot, .ddot, .vec:
            let glyph = switch accent {
            case .hat: "ˆ"
            case .tilde: "˜"
            case .dot: "˙"
            case .ddot: "¨"
            default: "→"
            }
            let mark = glyphs(glyph, font: font(size: accent == .vec ? s * 0.8 : s))
            let y = -(max(base.ascent, s * 0.45) + gap) - mark.descent
            box.place(mark, x: (base.width - mark.width) / 2 + skew, y: y)
            box.ascent = max(base.ascent, mark.ascent - y)
            return box
        }
    }
}
