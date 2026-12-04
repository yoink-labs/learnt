import Foundation

/// How a symbol is set and spaced (TeX atom classes, plus italic variables vs upright digits).
enum MathSymbolKind: Sendable, Equatable {
    case variable      // italic letter or lowercase Greek
    case number        // upright digits
    case ordinary      // upright symbol: ∞, ∂, capital Greek, ′, |, /
    case largeOperator // ∑ ∫ ∏
    case binary        // + − × ⋅ ±
    case relation      // = < ≤ ≈ →
    case open
    case close
    case punctuation
}

enum MathTextFont: Sendable, Equatable { case upright, italic, bold }
enum MathFractionStyle: Sendable, Equatable { case auto, display, text, binomial }
enum MathAccent: Sendable, Equatable { case hat, bar, vec, tilde, dot, ddot, overline }

indirect enum MathNode: Sendable, Equatable {
    case symbol(String, MathSymbolKind)
    /// An upright operator name such as `\sin` or `\operatorname{rank}`; `limits` stacks scripts in display mode.
    case function(String, limits: Bool)
    case text(String, MathTextFont)
    /// A list of atoms; a braced group `{…}` is a row and spaces as an ordinary atom (so `{,}` is a tight comma).
    case row([MathNode])
    case scripts(base: MathNode, sup: MathNode?, sub: MathNode?)
    case fraction(numerator: MathNode, denominator: MathNode, style: MathFractionStyle)
    case radical(MathNode, index: MathNode?)
    /// `\left( … \right)`; an empty string is the null delimiter `.`.
    case delimited(left: String, body: MathNode, right: String)
    case accent(MathAccent, MathNode)
    /// Horizontal space in em (negative for `\!`).
    case space(Double)
}

struct LaTeXParseResult: Sendable, Equatable {
    let node: MathNode
    /// Commands or constructs this renderer cannot typeset; non-empty means show the source instead.
    let unsupported: [String]
    var isSupported: Bool { unsupported.isEmpty }
}

func parseLaTeX(_ latex: String) -> LaTeXParseResult {
    LaTeXParser.parse(latex)
}

struct MathSymbol: Sendable {
    let char: String
    let kind: MathSymbolKind
    init(_ char: String, _ kind: MathSymbolKind) {
        self.char = char
        self.kind = kind
    }
}

enum LaTeXSymbols {
    static let greek: [String: MathSymbol] = {
        let lower: [(String, String)] = [
            ("alpha", "α"), ("beta", "β"), ("gamma", "γ"), ("delta", "δ"), ("epsilon", "ϵ"), ("varepsilon", "ε"),
            ("zeta", "ζ"), ("eta", "η"), ("theta", "θ"), ("vartheta", "ϑ"), ("iota", "ι"), ("kappa", "κ"),
            ("lambda", "λ"), ("mu", "μ"), ("nu", "ν"), ("xi", "ξ"), ("omicron", "ο"), ("pi", "π"), ("varpi", "ϖ"),
            ("rho", "ρ"), ("varrho", "ϱ"), ("sigma", "σ"), ("varsigma", "ς"), ("tau", "τ"), ("upsilon", "υ"),
            ("phi", "ϕ"), ("varphi", "φ"), ("chi", "χ"), ("psi", "ψ"), ("omega", "ω"),
        ]
        let upper: [(String, String)] = [
            ("Gamma", "Γ"), ("Delta", "Δ"), ("Theta", "Θ"), ("Lambda", "Λ"), ("Xi", "Ξ"), ("Pi", "Π"),
            ("Sigma", "Σ"), ("Upsilon", "Υ"), ("Phi", "Φ"), ("Psi", "Ψ"), ("Omega", "Ω"),
        ]
        var table: [String: MathSymbol] = [:]
        for (name, char) in lower { table[name] = MathSymbol(char, .variable) }
        for (name, char) in upper { table[name] = MathSymbol(char, .ordinary) }
        return table
    }()

    static let commands: [String: MathSymbol] = {
        var table = greek
        let groups: [(MathSymbolKind, [(String, String)])] = [
            (.binary, [
                ("cdot", "⋅"), ("times", "×"), ("div", "÷"), ("pm", "±"), ("mp", "∓"), ("ast", "∗"), ("star", "⋆"),
                ("circ", "∘"), ("bullet", "∙"), ("oplus", "⊕"), ("ominus", "⊖"), ("otimes", "⊗"), ("cup", "∪"),
                ("cap", "∩"), ("setminus", "∖"), ("wedge", "∧"), ("vee", "∨"), ("land", "∧"), ("lor", "∨"),
            ]),
            (.relation, [
                ("le", "≤"), ("leq", "≤"), ("ge", "≥"), ("geq", "≥"), ("ne", "≠"), ("neq", "≠"), ("approx", "≈"),
                ("sim", "∼"), ("simeq", "≃"), ("cong", "≅"), ("equiv", "≡"), ("propto", "∝"), ("to", "→"),
                ("rightarrow", "→"), ("leftarrow", "←"), ("gets", "←"), ("leftrightarrow", "↔"),
                ("Rightarrow", "⇒"), ("Leftarrow", "⇐"), ("Leftrightarrow", "⇔"), ("implies", "⟹"),
                ("iff", "⟺"), ("mapsto", "↦"), ("longrightarrow", "⟶"), ("ll", "≪"), ("gg", "≫"), ("in", "∈"),
                ("notin", "∉"), ("ni", "∋"), ("subset", "⊂"), ("subseteq", "⊆"), ("supset", "⊃"),
                ("supseteq", "⊇"), ("perp", "⊥"), ("parallel", "∥"), ("mid", "∣"), ("lt", "<"), ("gt", ">"),
                ("coloneqq", "≔"), ("leqslant", "⩽"), ("geqslant", "⩾"),
            ]),
            (.ordinary, [
                ("infty", "∞"), ("partial", "∂"), ("nabla", "∇"), ("degree", "°"), ("prime", "′"), ("hbar", "ℏ"),
                ("ell", "ℓ"), ("emptyset", "∅"), ("varnothing", "∅"), ("forall", "∀"), ("exists", "∃"),
                ("neg", "¬"), ("lnot", "¬"), ("angle", "∠"), ("triangle", "△"), ("ldots", "…"), ("dots", "…"),
                ("cdots", "⋯"), ("vdots", "⋮"), ("ddots", "⋱"), ("therefore", "∴"), ("because", "∵"),
                ("checkmark", "✓"), ("Re", "ℜ"), ("Im", "ℑ"), ("aleph", "ℵ"), ("vert", "|"), ("Vert", "‖"),
                ("dagger", "†"), ("square", "□"),
            ]),
            (.largeOperator, [
                ("sum", "∑"), ("prod", "∏"), ("coprod", "∐"), ("int", "∫"), ("iint", "∬"), ("iiint", "∭"),
                ("oint", "∮"), ("bigcup", "⋃"), ("bigcap", "⋂"), ("bigoplus", "⨁"), ("bigotimes", "⨂"),
            ]),
            (.open, [("langle", "⟨"), ("lfloor", "⌊"), ("lceil", "⌈"), ("lbrace", "{"), ("lvert", "|"), ("lVert", "‖")]),
            (.close, [("rangle", "⟩"), ("rfloor", "⌋"), ("rceil", "⌉"), ("rbrace", "}"), ("rvert", "|"), ("rVert", "‖")]),
            (.punctuation, [("colon", ":")]),
        ]
        for (kind, entries) in groups {
            for (name, char) in entries { table[name] = MathSymbol(char, kind) }
        }
        return table
    }()

    /// Kinds of characters typed directly in the source (ASCII operators, or Unicode symbols from the table).
    static let characters: [Character: MathSymbol] = {
        var table: [Character: MathSymbol] = [:]
        for symbol in commands.values where symbol.char.count == 1 {
            table[Character(symbol.char)] = symbol
        }
        let ascii: [(Character, String, MathSymbolKind)] = [
            ("+", "+", .binary), ("-", "−", .binary), ("*", "∗", .binary), ("=", "=", .relation),
            ("<", "<", .relation), (">", ">", .relation), (":", ":", .relation), (",", ",", .punctuation),
            (";", ";", .punctuation), ("(", "(", .open), ("[", "[", .open), (")", ")", .close), ("]", "]", .close),
            ("!", "!", .close), ("?", "?", .close), ("|", "|", .ordinary), ("/", "/", .ordinary), (".", ".", .ordinary),
            ("'", "′", .ordinary), ("−", "−", .binary), ("‖", "‖", .ordinary), ("{", "{", .open), ("}", "}", .close),
        ]
        for (char, glyph, kind) in ascii { table[char] = MathSymbol(glyph, kind) }
        return table
    }()

    /// Operator names set upright; the `true` ones take limits above/below in display mode.
    static let functions: [String: Bool] = [
        "sin": false, "cos": false, "tan": false, "cot": false, "sec": false, "csc": false, "sinh": false,
        "cosh": false, "tanh": false, "arcsin": false, "arccos": false, "arctan": false, "log": false, "ln": false,
        "lg": false, "exp": false, "deg": false, "dim": false, "ker": false, "arg": false, "hom": false,
        "lim": true, "max": true, "min": true, "sup": true, "inf": true, "det": true, "gcd": true, "Pr": true,
        "liminf": true, "limsup": true, "argmax": true, "argmin": true,
    ]

    static let blackboard: [Character: String] = [
        "R": "ℝ", "N": "ℕ", "Z": "ℤ", "Q": "ℚ", "C": "ℂ", "P": "ℙ", "H": "ℍ",
    ]

    static let delimiterCommands: [String: String] = [
        "{": "{", "}": "}", "lbrace": "{", "rbrace": "}", "|": "‖", "Vert": "‖", "lVert": "‖", "rVert": "‖",
        "vert": "|", "lvert": "|", "rvert": "|", "langle": "⟨", "rangle": "⟩", "lfloor": "⌊", "rfloor": "⌋",
        "lceil": "⌈", "rceil": "⌉",
    ]
}

struct LaTeXParser {
    private enum Stop { case end, brace, bracket, right }

    private let chars: [Character]
    private var pos = 0
    private var depth = 0
    private var unsupported: [String] = []

    private init(_ chars: [Character]) {
        self.chars = chars
    }

    static func parse(_ latex: String) -> LaTeXParseResult {
        guard latex.count <= 4_000 else { return LaTeXParseResult(node: .row([]), unsupported: ["equation too long"]) }
        var parser = LaTeXParser(Array(latex))
        let nodes = parser.parseRow(.end)
        return LaTeXParseResult(node: .row(nodes), unsupported: parser.unsupported)
    }

    private mutating func flag(_ what: String) {
        if !unsupported.contains(what) { unsupported.append(what) }
    }

    private var current: Character? { pos < chars.count ? chars[pos] : nil }

    private mutating func skipSpaces() {
        while let c = current, c.isWhitespace { pos += 1 }
    }

    private mutating func expect(_ c: Character) {
        if current == c { pos += 1 } else { flag("missing \(c)") }
    }

    private mutating func parseRow(_ stop: Stop) -> [MathNode] {
        depth += 1
        defer { depth -= 1 }
        if depth > 48 {
            flag("nesting too deep")
            pos = chars.count
            return []
        }
        var nodes: [MathNode] = []
        while let c = current {
            if c.isWhitespace { pos += 1; continue }
            if c == "}" {
                if stop == .brace { return nodes }
                flag("unbalanced }")
                pos += 1
                continue
            }
            if c == "]" && stop == .bracket { return nodes }
            if c == "^" || c == "_" {
                pos += 1
                let argument = parseArgument()
                attach(argument, superscript: c == "^", to: &nodes)
                continue
            }
            if stop == .right && peekCommand() == "right" { return nodes }
            if let atom = parseAtom() { nodes.append(atom) }
        }
        return nodes
    }

    private mutating func attach(_ argument: MathNode, superscript: Bool, to nodes: inout [MathNode]) {
        let base = nodes.popLast() ?? .row([])
        if case .scripts(let inner, let sup, let sub) = base {
            if superscript && sup == nil {
                nodes.append(.scripts(base: inner, sup: argument, sub: sub))
                return
            }
            if !superscript && sub == nil {
                nodes.append(.scripts(base: inner, sup: sup, sub: argument))
                return
            }
            flag(superscript ? "double superscript" : "double subscript")
            nodes.append(base)
            return
        }
        nodes.append(.scripts(base: base, sup: superscript ? argument : nil, sub: superscript ? nil : argument))
    }

    private func peekCommand() -> String? {
        guard current == "\\" else { return nil }
        var k = pos + 1
        var name = ""
        while k < chars.count, chars[k].isASCII, chars[k].isLetter {
            name.append(chars[k])
            k += 1
        }
        return name
    }

    private mutating func readCommandName() -> String {
        pos += 1 // the backslash
        guard let first = current else { return "" }
        guard first.isASCII && first.isLetter else {
            pos += 1
            return String(first)
        }
        var name = ""
        while let c = current, c.isASCII, c.isLetter {
            name.append(c)
            pos += 1
        }
        if current == "*" && (name == "operatorname") {
            pos += 1
            name += "*"
        }
        return name
    }

    private static func isDigit(_ c: Character) -> Bool { c >= "0" && c <= "9" }

    /// One atom, or nil for things that produce nothing (`%` comments, `\displaystyle`, errors).
    private mutating func parseAtom() -> MathNode? {
        guard let c = current else { return nil }
        if c == "\\" { return parseCommand() }
        if c == "{" {
            pos += 1
            let body = parseRow(.brace)
            expect("}")
            return .row(body)
        }
        if Self.isDigit(c) {
            var number = ""
            while let d = current, Self.isDigit(d) || (d == "." && pos + 1 < chars.count && Self.isDigit(chars[pos + 1])) {
                number.append(d)
                pos += 1
            }
            return .symbol(number, .number)
        }
        pos += 1
        switch c {
        case "~": return .space(1.0 / 3.0)
        case "%":
            while let d = current, !d.isNewline { pos += 1 }
            return nil
        case "&", "#":
            flag(String(c))
            return nil
        default: break
        }
        if let symbol = LaTeXSymbols.characters[c] { return .symbol(symbol.char, symbol.kind) }
        if c.isLetter { return .symbol(String(c), .variable) }
        return .symbol(String(c), .ordinary)
    }

    /// The argument of `^`, `_`, `\frac`…: a braced group (unwrapped when it holds one atom) or a single token.
    private mutating func parseArgument() -> MathNode {
        skipSpaces()
        guard let c = current, c != "}", c != "^", c != "_", c != "&" else {
            flag("missing argument")
            return .row([])
        }
        if c == "{" {
            pos += 1
            let body = parseRow(.brace)
            expect("}")
            return body.count == 1 ? body[0] : .row(body)
        }
        if Self.isDigit(c) {
            pos += 1
            return .symbol(String(c), .number)
        }
        return parseAtom() ?? .row([])
    }

    private mutating func parseOptionalArgument() -> MathNode? {
        skipSpaces()
        guard current == "[" else { return nil }
        pos += 1
        let body = parseRow(.bracket)
        expect("]")
        return body.count == 1 ? body[0] : .row(body)
    }

    /// A text-mode argument: raw characters with the common escapes, braces stripped.
    private mutating func readTextArgument() -> String {
        skipSpaces()
        guard let first = current else {
            flag("missing argument")
            return ""
        }
        guard first == "{" else {
            if first == "\\" {
                let name = readCommandName()
                if let symbol = LaTeXSymbols.commands[name] { return symbol.char }
                flag("\\" + name)
                return ""
            }
            pos += 1
            return String(first)
        }
        pos += 1
        var level = 1
        var out = ""
        while let c = current {
            if c == "\\", pos + 1 < chars.count {
                let next = chars[pos + 1]
                if "{}$%&#_ ".contains(next) {
                    out.append(next)
                    pos += 2
                    continue
                }
                if ",;:!".contains(next) {
                    if next != "!" { out += "\u{2009}" }
                    pos += 2
                    continue
                }
                let name = readCommandName()
                if let symbol = LaTeXSymbols.commands[name] {
                    out += symbol.char
                } else if name == "quad" || name == "qquad" {
                    out += "\u{2003}"
                } else {
                    flag("\\" + name)
                }
                continue
            }
            pos += 1
            switch c {
            case "{": level += 1
            case "}":
                level -= 1
                if level == 0 { return out }
            case "~": out += "\u{00A0}"
            default: out.append(c)
            }
        }
        flag("missing }")
        return out
    }

    /// A delimiter after `\left`, `\right` or `\big`: "" for the null delimiter `.`, nil when invalid.
    private mutating func parseDelimiter() -> String? {
        skipSpaces()
        guard let c = current else {
            flag("missing delimiter")
            return nil
        }
        if c == "\\" {
            let name = readCommandName()
            if let glyph = LaTeXSymbols.delimiterCommands[name] { return glyph }
            flag("\\" + name)
            return nil
        }
        pos += 1
        switch c {
        case ".": return ""
        case "(", ")", "[", "]", "|", "/": return String(c)
        case "<": return "⟨"
        case ">": return "⟩"
        default:
            flag("delimiter \(c)")
            return nil
        }
    }

    private mutating func parseLeftRight() -> MathNode? {
        guard let left = parseDelimiter() else { return nil }
        let body = parseRow(.right)
        guard peekCommand() == "right" else {
            flag("\\left without \\right")
            return .delimited(left: left, body: .row(body), right: "")
        }
        _ = readCommandName()
        let right = parseDelimiter() ?? ""
        return .delimited(left: left, body: .row(body), right: right)
    }

    private mutating func parseCommand() -> MathNode? {
        let name = readCommandName()
        switch name {
        case "": flag("\\"); return nil
        case ",", "thinspace": return .space(3.0 / 18.0)
        case ":", ">", "medspace": return .space(4.0 / 18.0)
        case ";", "thickspace": return .space(5.0 / 18.0)
        case "!", "negthinspace": return .space(-3.0 / 18.0)
        case " ": return .space(1.0 / 3.0)
        case "enspace": return .space(0.5)
        case "quad": return .space(1)
        case "qquad": return .space(2)
        case "{": return .symbol("{", .open)
        case "}": return .symbol("}", .close)
        case "$", "%", "&", "#", "_": return .symbol(name, .ordinary)
        case "|": return .symbol("‖", .ordinary)
        case "\\": flag("\\\\ (line break)"); return nil
        case "frac", "dfrac", "tfrac", "cfrac", "binom", "dbinom", "tbinom":
            let numerator = parseArgument()
            let denominator = parseArgument()
            let style: MathFractionStyle = switch name {
            case "dfrac", "cfrac": .display
            case "tfrac": .text
            case "binom", "dbinom", "tbinom": .binomial
            default: .auto
            }
            return .fraction(numerator: numerator, denominator: denominator, style: style)
        case "sqrt":
            let index = parseOptionalArgument()
            return .radical(parseArgument(), index: index)
        case "text", "textrm", "mbox", "textup", "textnormal", "mathrm", "textsf", "mathsf":
            return .text(readTextArgument(), .upright)
        case "textit", "mathit", "emph":
            return .text(readTextArgument(), .italic)
        case "textbf", "mathbf":
            return .text(readTextArgument(), .bold)
        case "operatorname", "operatorname*":
            return .function(readTextArgument(), limits: name.hasSuffix("*"))
        case "mathbb":
            let letters = readTextArgument()
            let mapped = letters.compactMap { LaTeXSymbols.blackboard[$0] }
            guard mapped.count == letters.count, !letters.isEmpty else {
                flag("\\mathbb")
                return nil
            }
            return .symbol(mapped.joined(), .ordinary)
        case "boldsymbol", "bm", "mathnormal", "mathstrut":
            return parseArgument()
        case "left":
            return parseLeftRight()
        case "right":
            flag("\\right without \\left")
            _ = parseDelimiter()
            return nil
        case "big", "Big", "bigg", "Bigg", "bigl", "Bigl", "biggl", "Biggl", "bigr", "Bigr", "biggr", "Biggr", "bigm", "Bigm":
            guard let glyph = parseDelimiter(), !glyph.isEmpty else { return nil }
            let kind: MathSymbolKind = name.hasSuffix("l") ? .open : name.hasSuffix("r") ? .close
                : (LaTeXSymbols.characters[Character(glyph)]?.kind ?? .ordinary)
            return .symbol(glyph, kind)
        case "hat", "widehat": return .accent(.hat, parseArgument())
        case "bar": return .accent(.bar, parseArgument())
        case "overline": return .accent(.overline, parseArgument())
        case "vec", "overrightarrow": return .accent(.vec, parseArgument())
        case "tilde", "widetilde": return .accent(.tilde, parseArgument())
        case "dot": return .accent(.dot, parseArgument())
        case "ddot": return .accent(.ddot, parseArgument())
        case "displaystyle", "textstyle", "limits", "nolimits", "nonumber", "notag", "relax":
            return nil
        default:
            if let limits = LaTeXSymbols.functions[name] { return .function(name, limits: limits) }
            if let symbol = LaTeXSymbols.commands[name] { return .symbol(symbol.char, symbol.kind) }
            flag("\\" + name)
            return nil
        }
    }
}
