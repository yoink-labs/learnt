import Foundation

/// A run of prose or one equation, as split out of tutor/learner text.
enum MathToken: Equatable, Sendable {
    case text(String)
    case math(latex: String, display: Bool)
}

/// Splits text into prose and math, following shared/src/math.ts `tokenizeMath`:
/// `$…$` inline (a `$` before a digit is currency unless it has a valid closer on the line; a closing `$`
/// must not follow a space nor precede a digit), `$$…$$` display, `\$` and `\\` escapes, and no math
/// inside backtick code spans or fenced blocks. Also accepts `\(…\)` inline and `\[…\]` display.
/// Unclosed delimiters stay text (with their source). With `provisional` (streaming), an unfinished
/// equation at the end is withheld instead of shown as text.
func tokenizeMath(_ source: String, provisional: Bool = false) -> [MathToken] {
    let s = Array(source)
    let n = s.count
    var tokens: [MathToken] = []
    var text = ""
    var open: (start: Int, width: Int)?
    var closers: [Int: Int]?

    func at(_ i: Int) -> Character? { i >= 0 && i < n ? s[i] : nil }
    func isSpace(_ c: Character?) -> Bool { c?.isWhitespace ?? false }
    func isDigit(_ c: Character?) -> Bool { guard let c else { return false }; return c >= "0" && c <= "9" }
    func isNewline(_ c: Character?) -> Bool { c?.isNewline ?? false }

    func appendText(_ t: String) {
        guard !t.isEmpty else { return }
        if case .text(let previous)? = tokens.last {
            tokens[tokens.count - 1] = .text(previous + t)
        } else {
            tokens.append(.text(t))
        }
    }
    func flush() {
        appendText(text)
        text = ""
    }
    func finish(_ end: Int, closed: Bool) {
        guard let current = open else { return }
        let (start, width) = (current.start, current.width)
        if closed {
            tokens.append(.math(latex: String(s[(start + width)..<(end - width)]), display: width == 2))
        } else {
            appendText(String(s[start..<end]))
        }
        open = nil
    }
    func isClosingInlineDollar(_ index: Int, _ openStart: Int) -> Bool {
        index > openStart + 1 && !isSpace(at(index - 1)) && !isDigit(at(index + 1))
    }
    func hasInlineCloser(_ openStart: Int) -> Bool {
        var j = openStart + 1
        while j < n {
            let c = s[j]
            if c == "\\" && (at(j + 1) == "$" || at(j + 1) == "\\") { j += 2; continue }
            if c.isNewline || c == "`" { return false }
            if c == "$" {
                if at(j + 1) == "$" { return false }
                return isClosingInlineDollar(j, openStart)
            }
            j += 1
        }
        return false
    }
    func indexOfNewline(from: Int) -> Int? {
        var k = from
        while k < n { if s[k].isNewline { return k }; k += 1 }
        return nil
    }
    func skipCode(_ start: Int) -> Int {
        var ticks = 0
        while at(start + ticks) == "`" { ticks += 1 }
        let atLineStart = start == 0 || isNewline(at(start - 1))
        if ticks >= 3 && atLineStart {
            var i = indexOfNewline(from: start + ticks)
            while let newline = i {
                let lineStart = newline + 1
                var run = 0
                while at(lineStart + run) == "`" { run += 1 }
                if run >= ticks {
                    if let end = indexOfNewline(from: lineStart + run) { return end + 1 }
                    return n
                }
                i = indexOfNewline(from: lineStart)
            }
            return n
        }
        if closers == nil {
            var found: [Int: Int] = [:]
            var previous: [Int: Int] = [:]
            var k = 0
            while k < n {
                guard s[k] == "`" else { k += 1; continue }
                let runStart = k
                while k < n && s[k] == "`" { k += 1 }
                let width = k - runStart
                if let prior = previous[width] { found[prior] = runStart + width }
                previous[width] = runStart
            }
            closers = found
        }
        return closers?[start] ?? (provisional ? n : start + ticks)
    }
    /// Index of the `\` in the `\)` / `\]` that closes a `\(` / `\[` opened before `from`.
    func bracketCloser(from: Int, _ close: Character) -> Int? {
        var j = from
        while j + 1 < n {
            if s[j] == "\\" {
                if s[j + 1] == close { return j }
                j += 2
                continue
            }
            j += 1
        }
        return nil
    }

    var i = 0
    while i < n {
        let ch = s[i]
        if open == nil && ch == "`" {
            let end = skipCode(i)
            text += String(s[i..<end])
            i = end
            continue
        }
        if ch == "\\" && (at(i + 1) == "$" || at(i + 1) == "\\") {
            if open == nil { text += at(i + 1) == "$" ? "$" : "\\\\" }
            i += 2
            continue
        }
        if open == nil && ch == "\\" && (at(i + 1) == "(" || at(i + 1) == "[") {
            let close: Character = at(i + 1) == "(" ? ")" : "]"
            if let j = bracketCloser(from: i + 2, close) {
                flush()
                tokens.append(.math(latex: String(s[(i + 2)..<j]), display: close == "]"))
                i = j + 2
                continue
            }
            if provisional {
                flush()
                return tokens
            }
            text.append(ch)
            i += 1
            continue
        }
        if ch.isNewline && open?.width == 1 { finish(i, closed: false) }
        if ch != "$" {
            if open == nil { text.append(ch) }
            i += 1
            continue
        }
        let width = at(i + 1) == "$" ? 2 : 1
        if let current = open, current.width == width {
            if width == 2 || isClosingInlineDollar(i, current.start) {
                finish(i + width, closed: true)
                i += width
                continue
            }
            // An inline `$` that cannot close here (after a space, before a digit); keep scanning.
            i += width
            continue
        }
        if open == nil || width == 2 {
            if width == 1 {
                let next = at(i + 1)
                if (next == nil && !provisional) || isSpace(next) || (isDigit(next) && !hasInlineCloser(i)) {
                    text += "$"
                    i += 1
                    continue
                }
            }
            if open != nil { finish(i, closed: false) }
            flush()
            open = (i, width)
        }
        i += width
    }
    if open != nil && !provisional { finish(n, closed: false) }
    flush()
    return tokens
}

/// Whether the text has at least one equation the renderer would typeset.
func containsMath(_ s: String) -> Bool {
    guard s.contains("$") || s.contains("\\(") || s.contains("\\[") else { return false }
    return tokenizeMath(s).contains { if case .math = $0 { return true } else { return false } }
}
