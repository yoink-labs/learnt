import SwiftUI

/// An equation entry row above the keyboard: inserts LaTeX snippets (at the end of the text), and in the chat composer the `$` math delimiter,
/// so a learner can type `\frac{11}{12}` without hunting for backslashes and braces.
struct MathKeyboardRow: ViewModifier {
    @Binding var text: String
    var delimiters: Bool
    @FocusState private var focused: Bool

    static let keys: [(label: String, insert: String, spoken: String)] = [
        ("a⁄b", "\\frac{}{}", "Fraction"),
        ("x²", "^{}", "Superscript"),
        ("x₂", "_{}", "Subscript"),
        ("√", "\\sqrt{}", "Square root"),
        ("π", "\\pi", "Pi"),
        ("×", "\\times", "Times"),
        ("÷", "\\div", "Divided by"),
        ("±", "\\pm", "Plus or minus"),
        ("≤", "\\le", "Less than or equal"),
        ("θ", "\\theta", "Theta"),
    ]

    func body(content: Content) -> some View {
        content
            .focused($focused)
            .toolbar {
                if focused {
                    ToolbarItemGroup(placement: .keyboard) {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 6) {
                                if delimiters {
                                    key("$", spoken: "Start or end math") { text += "$" }
                                }
                                ForEach(Self.keys, id: \.insert) { k in
                                    key(k.label, spoken: k.spoken) { text += k.insert }
                                }
                            }
                        }
                        .accessibilityIdentifier("math-keyboard-row")
                    }
                }
            }
    }

    private func key(_ label: String, spoken: String, action: @escaping () -> Void) -> some View {
        Button(label, action: action)
            .buttonStyle(.bordered)
            .accessibilityLabel(spoken)
    }
}

extension View {
    func mathKeyboardRow(text: Binding<String>, delimiters: Bool = false) -> some View {
        modifier(MathKeyboardRow(text: text, delimiters: delimiters))
    }
}
