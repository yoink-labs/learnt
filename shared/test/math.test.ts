import { describe, expect, it } from "vitest";
import { normalizeEquation, tokenizeMath } from "../src/math.ts";

describe("math tokens", () => {
  it("preserves source, display mode and positions", () => {
    const text = String.raw`Use $\frac{a}{b}$, then $$\int_0^1 x\,dx$$.`;
    const tokens = tokenizeMath(text);
    expect(tokens).toEqual([
      { kind: "text", text: "Use " },
      { kind: "math", latex: "\\frac{a}{b}", display: false, start: 4, end: 17 },
      { kind: "text", text: ", then " },
      { kind: "math", latex: "\\int_0^1 x\\,dx", display: true, start: 24, end: 42 },
      { kind: "text", text: "." },
    ]);
    for (const token of tokens) {
      if (token.kind === "math") expect(text.slice(token.start, token.end)).toContain(token.latex);
    }
  });

  it("handles escaped dollars and backslashes", () => {
    expect(tokenizeMath(String.raw`\$20 and $\text{\$}$`)).toMatchObject([
      { kind: "text", text: "$20 and " },
      { kind: "math", latex: "\\text{\\$}" },
    ]);
    expect(tokenizeMath(String.raw`\\$x$`)).toMatchObject([
      { kind: "text", text: "\\\\" },
      { kind: "math", latex: "x" },
    ]);
  });

  it("withholds the unfinished tail as streaming chunks arrive", () => {
    const text = String.raw`See $x$ and $$\frac{x}{2}$$`;
    for (let length = text.indexOf("and") + 4; length < text.length; length++) {
      expect(tokenizeMath(text.slice(0, length), true)).toMatchObject([
        { kind: "text", text: "See " },
        { kind: "math", latex: "x", display: false },
        { kind: "text", text: " and " },
      ]);
    }
    expect(tokenizeMath(text, true).at(-1)).toMatchObject({ kind: "math", latex: "\\frac{x}{2}", display: true });
  });

  it("preserves malformed source and resumes on the next line", () => {
    expect(tokenizeMath("First $x\nThen $y$ and $$z").slice(1)).toMatchObject([
      { kind: "unclosed", latex: "x" },
      { kind: "text", text: "\nThen " },
      { kind: "math", latex: "y" },
      { kind: "text", text: " and " },
      { kind: "unclosed", latex: "z", display: true },
    ]);
    expect(normalizeEquation(" x \n +\u00a0y ")).toBe("x+y");
  });

  it("treats currency as plain text while keeping numeric math expressions", () => {
    expect(tokenizeMath("Pay $5 for `$x$`")).toEqual([{ kind: "text", text: "Pay $5 for `$x$`" }]);
    expect(tokenizeMath("It costs $5 today.", true)).toEqual([{ kind: "text", text: "It costs $5 today." }]);
    expect(tokenizeMath("$5$", true)).toMatchObject([{ kind: "math", latex: "5" }]);
    expect(tokenizeMath("$5 and $10")).toEqual([{ kind: "text", text: "$5 and $10" }]);
    expect(tokenizeMath("It costs $5.")).toEqual([{ kind: "text", text: "It costs $5." }]);
    expect(tokenizeMath("The ticket is $5 and $10, so $x = 15$.")).toEqual([
      { kind: "text", text: "The ticket is $5 and $10, so " },
      { kind: "math", latex: "x = 15", display: false, start: 29, end: 37 },
      { kind: "text", text: "." },
    ]);
    expect(tokenizeMath("Answer: $5$ and $5 + x$")).toMatchObject([
      { kind: "text", text: "Answer: " },
      { kind: "math", latex: "5", display: false },
      { kind: "text", text: " and " },
      { kind: "math", latex: "5 + x", display: false },
    ]);
    expect(tokenizeMath("$ 5 + 5 $")).toEqual([{ kind: "text", text: "$ 5 + 5 $" }]);
  });

  it("ignores dollar signs inside inline code spans and fenced code blocks", () => {
    expect(tokenizeMath("Use `$x$` and ``$a + b$`` with $y$.")).toMatchObject([
      { kind: "text", text: "Use `$x$` and ``$a + b$`` with " },
      { kind: "math", latex: "y", display: false },
      { kind: "text", text: "." },
    ]);
    expect(tokenizeMath("```bash\necho $HOME and $PATH\n```\nThen $z$.")).toMatchObject([
      { kind: "text", text: "```bash\necho $HOME and $PATH\n```\nThen " },
      { kind: "math", latex: "z", display: false },
      { kind: "text", text: "." },
    ]);
    expect(tokenizeMath("Code `$x$", true)).toEqual([{ kind: "text", text: "Code `$x$" }]);
  });
});
