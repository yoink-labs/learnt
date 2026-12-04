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
});
