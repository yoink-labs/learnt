import SwiftUI
import UIKit

/// Tutor or learner text with math: prose as inline Markdown, inline equations flowing in the paragraph
/// (as baseline-aligned template images, so they wrap with the text and take its foreground colour), and
/// display equations centred on their own line. Unsupported equations show their source.
struct MathText: View {
    let source: String
    let fontSize: CGFloat
    let provisional: Bool

    @Environment(\.displayScale) private var displayScale

    init(_ source: String, fontSize: CGFloat = 17, provisional: Bool = false) {
        self.source = source
        self.fontSize = fontSize
        self.provisional = provisional
    }

    var body: some View {
        let blocks = MathTextBlock.blocks(tokenizeMath(source, provisional: provisional))
        if blocks.count == 1, case .inline(let pieces) = blocks[0] {
            paragraph(pieces)
        } else {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(blocks.indices, id: \.self) { index in
                    switch blocks[index] {
                    case .inline(let pieces): paragraph(pieces)
                    case .display(let latex): displayEquation(latex)
                    }
                }
            }
        }
    }

    private func paragraph(_ pieces: [MathTextBlock.Piece]) -> some View {
        var result: Text?
        for piece in pieces {
            let next: Text = switch piece {
            case .text(let text): Self.markdown(text)
            case .math(let latex): inlineEquation(latex)
            }
            result = result.map { Text("\($0)\(next)") } ?? next
        }
        return (result ?? Text(verbatim: "")).font(.system(size: fontSize))
    }

    private func inlineEquation(_ latex: String) -> Text {
        guard let rendered = renderedMath(latex: latex, display: false, fontSize: fontSize, color: .black, scale: displayScale) else {
            return Text(verbatim: "$\(latex)$").font(.system(size: fontSize * 0.88, design: .monospaced))
        }
        return Text(Image(uiImage: rendered.image).renderingMode(.template))
            .baselineOffset(-rendered.depth)
            .accessibilityLabel(spokenMath(latex))
    }

    private func displayEquation(_ latex: String) -> some View {
        ViewThatFits(in: .horizontal) {
            MathView(latex: latex, display: true, fontSize: fontSize)
                .frame(maxWidth: .infinity)
            ScrollView(.horizontal, showsIndicators: false) {
                MathView(latex: latex, display: true, fontSize: fontSize)
            }
        }
        .padding(.vertical, 2)
    }

    static func markdown(_ text: String) -> Text {
        if let attributed = try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) {
            return Text(attributed)
        }
        return Text(verbatim: text)
    }
}

enum MathTextBlock: Equatable {
    enum Piece: Equatable {
        case text(String)
        case math(String)
    }

    case inline([Piece])
    case display(String)

    /// Groups tokens into paragraphs and display equations, dropping the line breaks around display math.
    static func blocks(_ tokens: [MathToken]) -> [MathTextBlock] {
        var blocks: [MathTextBlock] = []
        var pieces: [Piece] = []
        var trimLeading = false
        func flush() {
            if !pieces.isEmpty { blocks.append(.inline(pieces)) }
            pieces = []
        }
        for token in tokens {
            switch token {
            case .text(var text):
                if trimLeading {
                    text = String(text.drop { $0.isNewline })
                    trimLeading = false
                }
                if !text.isEmpty { pieces.append(.text(text)) }
            case .math(let latex, display: false):
                trimLeading = false
                pieces.append(.math(latex))
            case .math(let latex, display: true):
                if case .text(let text)? = pieces.last {
                    let trimmed = String(text.reversed().drop { $0.isNewline }.reversed())
                    pieces.removeLast()
                    if !trimmed.trimmingCharacters(in: .whitespaces).isEmpty { pieces.append(.text(trimmed)) }
                }
                flush()
                blocks.append(.display(latex))
                trimLeading = true
            }
        }
        flush()
        return blocks
    }
}

// MARK: Images

/// A typeset equation as an image, with how far it hangs below the baseline.
final class RenderedMathImage {
    let image: UIImage
    let depth: CGFloat

    init(image: UIImage, depth: CGFloat) {
        self.image = image
        self.depth = depth
    }
}

@MainActor private let mathImageCache: NSCache<NSString, RenderedMathImage> = {
    let cache = NSCache<NSString, RenderedMathImage>()
    cache.countLimit = 400
    return cache
}()

/// Renders (and caches) an equation; nil when the LaTeX is unsupported.
@MainActor
func renderedMath(latex: String, display: Bool, fontSize: CGFloat, color: UIColor, scale: CGFloat) -> RenderedMathImage? {
    var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
    color.getRed(&red, green: &green, blue: &blue, alpha: &alpha)
    let key = "\(display ? "D" : "I")|\(fontSize)|\(scale)|\(red),\(green),\(blue),\(alpha)|\(latex)" as NSString
    if let cached = mathImageCache.object(forKey: key) { return cached }
    guard let rendering = typesetMath(latex, display: display, fontSize: fontSize) else { return nil }
    let format = UIGraphicsImageRendererFormat()
    format.scale = scale > 0 ? scale : 3
    format.opaque = false
    let image = UIGraphicsImageRenderer(size: rendering.size, format: format).image { context in
        let cg = context.cgContext
        cg.translateBy(x: -rendering.bounds.minX, y: -rendering.bounds.minY)
        cg.setFillColor(color.cgColor)
        for path in rendering.paths {
            cg.addPath(path)
            cg.fillPath()
        }
    }
    let rendered = RenderedMathImage(image: image, depth: rendering.depthBelowBaseline)
    mathImageCache.setObject(rendered, forKey: key)
    return rendered
}

/// An equation drawn in `color`, e.g. for `GraphicsContext.draw(Image(uiImage:), in:)` on a canvas.
/// Nil when the LaTeX is unsupported (draw the source text instead).
@MainActor
func mathImage(latex: String, display: Bool, fontSize: CGFloat, color: UIColor, scale: CGFloat = 0) -> UIImage? {
    let resolvedScale = scale > 0 ? scale : max(UITraitCollection.current.displayScale, 2)
    return renderedMath(latex: latex, display: display, fontSize: fontSize, color: color, scale: resolvedScale)?.image
}

#Preview {
    ScrollView {
        VStack(alignment: .leading, spacing: 16) {
            MathText(#"The orbit radius is $r_A = 15{,}000\,\text{km}$, so the **ratio** is $\frac{11}{12}$ and $x^2 + y^2 = r^2$ holds for every point on the circle; also $\sqrt{2} \approx 1.414$ and $\pi r^2$."#)
            MathText("Angular momentum is conserved:\n$$\\frac{d}{dt}(I\\omega) = 0$$\nso $\\Delta t \\le 2\\,\\text{s}$. It costs $5 and $10.")
                .foregroundStyle(.white)
                .padding()
                .background(.blue, in: .rect(cornerRadius: 16))
            MathText(#"Unsupported: $\begin{pmatrix} 1 \end{pmatrix}$ stays as source."#)
        }
        .padding()
    }
}
