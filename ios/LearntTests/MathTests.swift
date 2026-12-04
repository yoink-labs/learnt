import UIKit
import XCTest
@testable import learnt

/// Tokenizer cases mirror shared/test/math.test.ts; then the LaTeX parser, spoken form and rendering.
final class MathTests: XCTestCase {
    // MARK: Tokenizer

    func testInlineAndDisplayMath() {
        XCTAssertEqual(tokenizeMath(#"Use $\frac{a}{b}$, then $$\int_0^1 x\,dx$$."#), [
            .text("Use "),
            .math(latex: #"\frac{a}{b}"#, display: false),
            .text(", then "),
            .math(latex: #"\int_0^1 x\,dx"#, display: true),
            .text("."),
        ])
    }

    func testBackslashDelimiters() {
        XCTAssertEqual(tokenizeMath(#"So \(x^2\) and \[\sqrt{2}\] end"#), [
            .text("So "), .math(latex: "x^2", display: false), .text(" and "),
            .math(latex: #"\sqrt{2}"#, display: true), .text(" end"),
        ])
        XCTAssertEqual(tokenizeMath(#"Just \( a paren"#), [.text(#"Just \( a paren"#)])
    }

    func testEscapedDollarsAndBackslashes() {
        XCTAssertEqual(tokenizeMath(#"\$20 and $\text{\$}$"#), [.text("$20 and "), .math(latex: #"\text{\$}"#, display: false)])
        XCTAssertEqual(tokenizeMath(#"\\$x$"#), [.text(#"\\"#), .math(latex: "x", display: false)])
    }

    func testUnclosedStaysTextAndResumesOnNextLine() {
        XCTAssertEqual(tokenizeMath("First $x\nThen $y$ and $$z"), [
            .text("First $x\nThen "), .math(latex: "y", display: false), .text(" and $$z"),
        ])
    }

    func testProvisionalWithholdsTheUnfinishedTail() {
        let text = #"See $x$ and $$\frac{x}{2}$$"#
        let prefix = [MathToken.text("See "), .math(latex: "x", display: false), .text(" and ")]
        let start = text.distance(from: text.startIndex, to: text.range(of: "and")!.lowerBound) + 4
        for length in start..<text.count {
            XCTAssertEqual(tokenizeMath(String(text.prefix(length)), provisional: true), prefix, "length \(length)")
        }
        XCTAssertEqual(tokenizeMath(text, provisional: true).last, .math(latex: #"\frac{x}{2}"#, display: true))
    }

    func testCurrencyIsPlainText() {
        XCTAssertEqual(tokenizeMath("Pay $5 for `$x$`"), [.text("Pay $5 for `$x$`")])
        XCTAssertEqual(tokenizeMath("It costs $5 today.", provisional: true), [.text("It costs $5 today.")])
        XCTAssertEqual(tokenizeMath("$5$", provisional: true), [.math(latex: "5", display: false)])
        XCTAssertEqual(tokenizeMath("$5 and $10"), [.text("$5 and $10")])
        XCTAssertEqual(tokenizeMath("It costs $5."), [.text("It costs $5.")])
        XCTAssertEqual(tokenizeMath("The ticket is $5 and $10, so $x = 15$."), [
            .text("The ticket is $5 and $10, so "), .math(latex: "x = 15", display: false), .text("."),
        ])
        XCTAssertEqual(tokenizeMath("Answer: $5$ and $5 + x$"), [
            .text("Answer: "), .math(latex: "5", display: false), .text(" and "), .math(latex: "5 + x", display: false),
        ])
        XCTAssertEqual(tokenizeMath("$ 5 + 5 $"), [.text("$ 5 + 5 $")])
    }

    func testCodeSpansAndFencesAreNotMath() {
        XCTAssertEqual(tokenizeMath("Use `$x$` and ``$a + b$`` with $y$."), [
            .text("Use `$x$` and ``$a + b$`` with "), .math(latex: "y", display: false), .text("."),
        ])
        XCTAssertEqual(tokenizeMath("```bash\necho $HOME and $PATH\n```\nThen $z$."), [
            .text("```bash\necho $HOME and $PATH\n```\nThen "), .math(latex: "z", display: false), .text("."),
        ])
        XCTAssertEqual(tokenizeMath("Code `$x$", provisional: true), [.text("Code `$x$")])
    }

    func testContainsMath() {
        XCTAssertTrue(containsMath(#"so $r_A = 15{,}000\,\text{km}$"#))
        XCTAssertTrue(containsMath(#"\[x\]"#))
        XCTAssertFalse(containsMath("It costs $5 and $10."))
        XCTAssertFalse(containsMath("plain"))
    }

    func testDisplayMathSplitsParagraphs() {
        let blocks = MathTextBlock.blocks(tokenizeMath("Conserved:\n$$I\\omega$$\nso $x$."))
        XCTAssertEqual(blocks, [
            .inline([.text("Conserved:")]), .display(#"I\omega"#), .inline([.text("so "), .math("x"), .text(".")]),
        ])
    }

    // MARK: Parser

    func testFractions() {
        XCTAssertEqual(parseLaTeX(#"\frac{11}{12}"#).node, .row([
            .fraction(numerator: .symbol("11", .number), denominator: .symbol("12", .number), style: .auto),
        ]))
        XCTAssertEqual(parseLaTeX(#"\dfrac12"#).node, .row([
            .fraction(numerator: .symbol("1", .number), denominator: .symbol("2", .number), style: .display),
        ]))
        XCTAssertEqual(parseLaTeX(#"\tfrac{a}{b+c}"#).node, .row([
            .fraction(numerator: .symbol("a", .variable),
                      denominator: .row([.symbol("b", .variable), .symbol("+", .binary), .symbol("c", .variable)]),
                      style: .text),
        ]))
    }

    func testScriptsInEitherOrder() {
        let expected = MathNode.row([.scripts(base: .symbol("x", .variable), sup: .symbol("2", .number), sub: .symbol("i", .variable))])
        XCTAssertEqual(parseLaTeX("x_i^2").node, expected)
        XCTAssertEqual(parseLaTeX("x^2_i").node, expected)
        XCTAssertEqual(parseLaTeX("x^{n+1}").node, .row([
            .scripts(base: .symbol("x", .variable), sup: .row([.symbol("n", .variable), .symbol("+", .binary), .symbol("1", .number)]), sub: nil),
        ]))
        XCTAssertEqual(parseLaTeX("x^23").node, .row([
            .scripts(base: .symbol("x", .variable), sup: .symbol("2", .number), sub: nil), .symbol("3", .number),
        ]))
        XCTAssertFalse(parseLaTeX("x^2^3").isSupported)
    }

    func testRoots() {
        XCTAssertEqual(parseLaTeX(#"\sqrt{2}"#).node, .row([.radical(.symbol("2", .number), index: nil)]))
        XCTAssertEqual(parseLaTeX(#"\sqrt[3]{x}"#).node, .row([.radical(.symbol("x", .variable), index: .symbol("3", .number))]))
    }

    func testTextAndTightComma() {
        let parsed = parseLaTeX(#"r_A = 15{,}000\,\text{km}"#)
        XCTAssertTrue(parsed.isSupported)
        XCTAssertEqual(parsed.node, .row([
            .scripts(base: .symbol("r", .variable), sup: nil, sub: .symbol("A", .variable)),
            .symbol("=", .relation),
            .symbol("15", .number),
            .row([.symbol(",", .punctuation)]),
            .symbol("000", .number),
            .space(3.0 / 18.0),
            .text("km", .upright),
        ]))
        XCTAssertEqual(parseLaTeX(#"\mathrm{d}x"#).node, .row([.text("d", .upright), .symbol("x", .variable)]))
        XCTAssertEqual(parseLaTeX(#"\operatorname{rank}"#).node, .row([.function("rank", limits: false)]))
    }

    func testSymbols() {
        XCTAssertEqual(parseLaTeX(#"\omega \Delta t \pi r^2"#).node, .row([
            .symbol("ω", .variable), .symbol("Δ", .ordinary), .symbol("t", .variable), .symbol("π", .variable),
            .scripts(base: .symbol("r", .variable), sup: .symbol("2", .number), sub: nil),
        ]))
        XCTAssertEqual(parseLaTeX(#"a \cdot b \times c \le d \approx e - 3.14"#).node, .row([
            .symbol("a", .variable), .symbol("⋅", .binary), .symbol("b", .variable), .symbol("×", .binary),
            .symbol("c", .variable), .symbol("≤", .relation), .symbol("d", .variable), .symbol("≈", .relation),
            .symbol("e", .variable), .symbol("−", .binary), .symbol("3.14", .number),
        ]))
        XCTAssertEqual(parseLaTeX(#"\sin\theta"#).node, .row([.function("sin", limits: false), .symbol("θ", .variable)]))
    }

    func testDelimitersAndAccents() {
        XCTAssertEqual(parseLaTeX(#"\left( \frac{a}{b} \right)"#).node, .row([
            .delimited(left: "(", body: .row([.fraction(numerator: .symbol("a", .variable), denominator: .symbol("b", .variable), style: .auto)]), right: ")"),
        ]))
        XCTAssertEqual(parseLaTeX(#"\left.x\right|"#).node, .row([.delimited(left: "", body: .row([.symbol("x", .variable)]), right: "|")]))
        XCTAssertEqual(parseLaTeX(#"\vec{v} \hat x"#).node, .row([.accent(.vec, .symbol("v", .variable)), .accent(.hat, .symbol("x", .variable))]))
        XCTAssertFalse(parseLaTeX(#"\left( x"#).isSupported)
    }

    func testTutorExamplesAreSupported() {
        let examples = [
            #"r_A = 15{,}000\,\text{km}"#, #"\frac{11}{12}"#, "x^2 + y^2 = r^2", #"\sqrt{2}"#, #"\pi r^2"#,
            #"\frac{d}{dt}(I\omega) = 0"#, #"\omega"#, #"a \cdot b"#, #"a \times b"#, #"x \le 3"#, #"\pi \approx 3.14"#,
            #"\Delta t"#, #"\sum_{i=1}^{n} i^2"#, #"\int_0^1 x\,dx"#, #"\lim_{x \to \infty} \frac{1}{x} = 0"#,
            #"\bar{x} \pm \sigma"#, #"90^\circ"#, #"30\degree"#, #"\binom{n}{k}"#, #"\mathbb{R}"#,
            #"f'(x) \ne 0 \quad \text{for } x \geq 1"#, #"\partial_t u = \nabla^2 u"#, #"1, 2, \ldots, n"#,
        ]
        for latex in examples {
            XCTAssertEqual(parseLaTeX(latex).unsupported, [], latex)
        }
    }

    func testUnsupportedIsFlagged() {
        XCTAssertEqual(parseLaTeX(#"\foo{x} + 1"#).unsupported, [#"\foo"#])
        XCTAssertFalse(parseLaTeX(#"\begin{pmatrix} 1 & 2 \end{pmatrix}"#).isSupported)
        XCTAssertFalse(parseLaTeX(#"a \\ b"#).isSupported)
        XCTAssertFalse(parseLaTeX("{x").isSupported)
        XCTAssertFalse(parseLaTeX(#"\frac{1}"#).isSupported)
        XCTAssertFalse(parseLaTeX(String(repeating: "{", count: 200)).isSupported)
    }

    // MARK: Speech

    func testSpokenForm() {
        XCTAssertEqual(spokenMath(#"r_A = 15{,}000\,\text{km}"#), "r sub A equals 15,000 km")
        XCTAssertEqual(spokenMath(#"\frac{11}{12}"#), "11 over 12")
        XCTAssertEqual(spokenMath("x^2 + y^2 = r^2"), "x squared plus y squared equals r squared")
        XCTAssertEqual(spokenMath(#"\sqrt{2} \approx 1.414"#), "the square root of 2 is approximately 1.414")
        XCTAssertEqual(spokenMath(#"\Delta t \le 2"#), "Delta t is less than or equal to 2")
        XCTAssertEqual(spokenMath(#"\unknown"#), #"\unknown"#)
    }

    // MARK: Rendering

    @MainActor
    func testMathImageDrawsAFraction() throws {
        let image = try XCTUnwrap(mathImage(latex: #"\frac{11}{12}"#, display: false, fontSize: 17, color: .black, scale: 2))
        XCTAssertGreaterThan(image.size.width, 10)
        XCTAssertGreaterThan(image.size.height, 17)
        XCTAssertGreaterThan(try inkedPixels(image), 50)
        XCTAssertNil(mathImage(latex: #"\begin{matrix}"#, display: false, fontSize: 17, color: .black))
    }

    func testFractionSitsOnTheAxisAndScriptsAreRaised() {
        let fraction = typesetMath(#"\frac{11}{12}"#, display: false, fontSize: 20)!
        XCTAssertGreaterThan(fraction.baselineFromTop, 10, "numerator above the baseline")
        XCTAssertGreaterThan(fraction.depthBelowBaseline, 4, "denominator below the baseline")
        let display = typesetMath(#"\frac{11}{12}"#, display: true, fontSize: 20)!
        XCTAssertGreaterThan(display.size.height, fraction.size.height, "display fractions use larger parts")
        let squared = typesetMath("x^2", display: false, fontSize: 20)!
        let plain = typesetMath("x", display: false, fontSize: 20)!
        XCTAssertGreaterThan(squared.baselineFromTop, plain.baselineFromTop + 4)
        XCTAssertNotNil(typesetMath(#"\sqrt[3]{\frac{a}{b}} + \left[\sum_{i=1}^n x_i\right] + \vec{v} + \hat{x}"#, display: true, fontSize: 17))
    }

    private func inkedPixels(_ image: UIImage) throws -> Int {
        let cgImage = try XCTUnwrap(image.cgImage)
        let width = cgImage.width, height = cgImage.height
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8,
                                          bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
                                          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
            context.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        XCTAssertTrue(drawn)
        return stride(from: 3, to: pixels.count, by: 4).filter { pixels[$0] > 128 }.count
    }
}
