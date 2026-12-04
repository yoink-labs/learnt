import Foundation

/// A spoken form of an equation for VoiceOver, e.g. "r sub A equals 15,000 km" or "11 over 12".
/// Unsupported LaTeX is spoken as its source.
func spokenMath(_ latex: String) -> String {
    let parsed = parseLaTeX(latex)
    guard parsed.isSupported else { return latex }
    return spokenMath(parsed.node)
}

func spokenMath(_ node: MathNode) -> String {
    MathSpeech.join(MathSpeech.pieces(node))
}

enum MathSpeech {
    struct Piece {
        var text: String
        /// No space before this piece (punctuation) / after it (inside a number such as 15{,}000).
        var gluePrevious = false
        var glueNext = false
    }

    static let names: [String: String] = {
        var table: [String: String] = [
            "+": "plus", "−": "minus", "=": "equals", "<": "is less than", ">": "is greater than",
            "×": "times", "⋅": "times", "∗": "times", "÷": "divided by", "±": "plus or minus", "∓": "minus or plus",
            "≤": "is less than or equal to", "≥": "is greater than or equal to", "⩽": "is less than or equal to",
            "⩾": "is greater than or equal to", "≠": "is not equal to", "≈": "is approximately",
            "∼": "is similar to", "≃": "is approximately", "≅": "is congruent to", "≡": "is equivalent to",
            "∝": "is proportional to", "→": "to", "⟶": "to", "←": "from", "↔": "if and only if",
            "⇒": "implies", "⟹": "implies", "⇐": "is implied by", "⇔": "if and only if", "⟺": "if and only if",
            "↦": "maps to", "≪": "is much less than", "≫": "is much greater than", "∈": "in", "∉": "not in",
            "⊂": "subset of", "⊆": "subset of or equal to", "⊃": "superset of", "⊇": "superset of or equal to",
            "⊥": "is perpendicular to", "∥": "is parallel to", "∞": "infinity", "∂": "partial", "∇": "nabla",
            "°": "degrees", "∘": "composed with", "′": "prime", "ℏ": "h bar", "∅": "the empty set", "∀": "for all",
            "∃": "there exists", "¬": "not", "∠": "angle", "△": "triangle", "…": "dot dot dot", "⋯": "dot dot dot",
            "∴": "therefore", "∵": "because", "∑": "the sum", "∏": "the product", "∫": "the integral",
            "∬": "the double integral", "∭": "the triple integral", "∮": "the contour integral",
            "∪": "union", "∩": "intersection", "∧": "and", "∨": "or", "(": "open paren", ")": "close paren",
            "[": "open bracket", "]": "close bracket", "{": "open brace", "}": "close brace", "|": "vertical bar",
            "⟨": "open angle", "⟩": "close angle", "/": "slash", "!": "factorial", "ℝ": "the reals",
            "ℕ": "the naturals", "ℤ": "the integers", "ℚ": "the rationals", "ℂ": "the complex numbers",
            "∣": "divides", "∖": "minus", "⊕": "direct sum", "⊗": "tensor",
        ]
        for (name, symbol) in LaTeXSymbols.greek { table[symbol.char] = name }
        return table
    }()

    static func join(_ pieces: [Piece]) -> String {
        var out = ""
        var previous: Piece?
        for piece in pieces where !piece.text.isEmpty {
            if let previous, !previous.glueNext, !piece.gluePrevious { out += " " }
            out += piece.text
            previous = piece
        }
        return out
    }

    private static func word(_ s: String) -> Piece { Piece(text: s) }

    private static func spoken(_ node: MathNode) -> String { join(pieces(node)) }

    static func pieces(_ node: MathNode) -> [Piece] {
        switch node {
        case .symbol(let s, let kind):
            switch kind {
            case .number: return [word(s)]
            case .punctuation: return [Piece(text: s, gluePrevious: true)]
            case .open, .close:
                return [word(names[s] ?? s)]
            default: return [word(names[s] ?? s)]
            }
        case .function(let name, _):
            return [word(name)]
        case .text(let s, _):
            let trimmed = s.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? [] : [word(trimmed)]
        case .row(let children):
            // A braced comma or point between digits (`15{,}000`) reads as part of the number.
            if children.count == 1, case .symbol(let s, _) = children[0], s == "," || s == "." {
                return [Piece(text: s, gluePrevious: true, glueNext: true)]
            }
            return children.flatMap(pieces)
        case .scripts(let base, let sup, let sub):
            var out = pieces(base)
            let isLargeOperator: Bool = if case .symbol(_, .largeOperator) = base { true } else if case .function(_, true) = base { true } else { false }
            if isLargeOperator {
                if let sub { out += [word("from")] + pieces(sub) }
                if let sup { out += [word("to")] + pieces(sup) }
                if sub != nil || sup != nil { out.append(word("of")) }
                return out
            }
            if let sub { out += [word("sub")] + pieces(sub) }
            if let sup {
                switch spoken(sup) {
                case "2": out.append(word("squared"))
                case "3": out.append(word("cubed"))
                case "composed with", "degrees": out.append(word("degrees"))
                case "prime": out.append(word("prime"))
                case let power: out += [word("to the power of"), word(power)]
                }
            }
            return out
        case .fraction(let numerator, let denominator, let style):
            return pieces(numerator) + [word(style == .binomial ? "choose" : "over")] + pieces(denominator)
        case .radical(let body, let index):
            guard let index else { return [word("the square root of")] + pieces(body) }
            let n = spoken(index)
            let lead = switch n {
            case "2": "the square root of"
            case "3": "the cube root of"
            default: "the \(n)th root of"
            }
            return [word(lead)] + pieces(body)
        case .delimited(let left, let body, let right):
            var out: [Piece] = []
            if !left.isEmpty { out.append(word(names[left] ?? left)) }
            out += pieces(body)
            if !right.isEmpty { out.append(word(names[right] ?? right)) }
            return out
        case .accent(let accent, let body):
            switch accent {
            case .hat: return pieces(body) + [word("hat")]
            case .bar, .overline: return pieces(body) + [word("bar")]
            case .tilde: return pieces(body) + [word("tilde")]
            case .dot: return pieces(body) + [word("dot")]
            case .ddot: return pieces(body) + [word("double dot")]
            case .vec: return [word("vector")] + pieces(body)
            }
        case .space:
            return []
        }
    }
}
