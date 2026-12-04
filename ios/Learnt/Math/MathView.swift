import SwiftUI

/// One typeset equation, drawn in the current foreground style. Its first-text baseline is the equation's
/// baseline, so `HStack(alignment: .firstTextBaseline)` lines it up with text (fractions sit on the math axis).
/// Unsupported LaTeX is shown as monospaced source.
struct MathView: View {
    let latex: String
    let display: Bool
    let fontSize: CGFloat

    init(latex: String, display: Bool = false, fontSize: CGFloat = 17) {
        self.latex = latex
        self.display = display
        self.fontSize = fontSize
    }

    var body: some View {
        let parsed = parseLaTeX(latex)
        if parsed.isSupported {
            let rendering = typesetMath(parsed.node, display: display, fontSize: fontSize)
            Canvas { context, _ in
                context.translateBy(x: -rendering.bounds.minX, y: -rendering.bounds.minY)
                for path in rendering.paths {
                    context.fill(Path(path), with: .foreground)
                }
            }
            .frame(width: rendering.size.width, height: rendering.size.height)
            .alignmentGuide(.firstTextBaseline) { _ in rendering.baselineFromTop }
            .alignmentGuide(.lastTextBaseline) { _ in rendering.baselineFromTop }
            .accessibilityElement()
            .accessibilityLabel(spokenMath(parsed.node))
        } else {
            MathSourceText(latex: latex, display: display, fontSize: fontSize)
        }
    }
}

/// The honest fallback: the equation's source, delimiters included.
struct MathSourceText: View {
    let latex: String
    let display: Bool
    let fontSize: CGFloat

    var body: some View {
        Text(verbatim: display ? "$$\(latex)$$" : "$\(latex)$")
            .font(.system(size: fontSize * 0.88, design: .monospaced))
            .accessibilityLabel(latex)
    }
}

#Preview {
    VStack(alignment: .leading, spacing: 16) {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text("Radius")
            MathView(latex: #"r_A = 15{,}000\,\text{km}"#)
            Text("and")
            MathView(latex: #"\frac{11}{12}"#)
        }
        MathView(latex: #"\frac{d}{dt}(I\omega) = 0"#, display: true)
        MathView(latex: #"x^2 + y^2 = r^2,\ \sqrt{2} \approx 1.414,\ \sqrt[3]{x}"#)
        MathView(latex: #"\sum_{i=1}^{n} i = \frac{n(n+1)}{2}"#, display: true)
        MathView(latex: #"\left(\frac{a}{b}\right)^2 \le \hat{x} \cdot \vec{v} \times \bar{y}"#, display: true)
        MathView(latex: #"\begin{matrix} a \end{matrix}"#)
    }
    .padding()
}
