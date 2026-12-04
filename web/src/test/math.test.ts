import { describe, expect, it } from "vitest";
import { sanitizeMath } from "../math/render.ts";
import { typeset } from "../math/typeset.ts";
import { delimit, displayLatex, equationAt, insertAt, mathAnswer, readDerivation, structures, writeDerivation } from "../math/source.ts";

describe("equation editor source", () => {
  it("inserts fraction and integral templates with a selected first slot", () => {
    for (const label of ["Fraction", "Integral"]) {
      const key = structures.find((entry) => entry.label === label)!;
      const inserted = insertAt("E= ", 3, 3, key.latex, key.slot);
      expect(inserted.text.slice(inserted.start, inserted.end)).toBe(label === "Fraction" ? "a" : "0");
      expect(typeset(inserted.text, false)).toContain(label === "Fraction" ? "<mfrac>" : "∫");
    }
  });

  it("replaces one selected derivation line without rewriting its neighbors", () => {
    const latex = String.raw`\begin{aligned} x &= 1 \\ y &= 4 \\ z &= 3 \end{aligned}`;
    const whole = `Start $$${latex}$$ end`;
    const edit = equationAt(whole, whole.indexOf("y"), whole.indexOf("y") + 1);
    expect(edit.display).toBe(true);
    const parts = readDerivation(edit.latex);
    expect(parts.lines).toHaveLength(3);
    parts.lines[1] = " y &= 2 ";
    const saved = whole.slice(0, edit.start) + delimit(writeDerivation(parts), true) + whole.slice(edit.end);
    expect(saved).toBe(whole.replace("y &= 4", "y &= 2"));
    expect(displayLatex(String.raw`x=1\\y=2\\z=3`, true)).toBe(String.raw`\begin{aligned}x&=1\\y&=2\\z&=3\end{aligned}`);
    expect(displayLatex(String.raw`\frac{x=y}{2}=3\\z&=4`, true)).toBe(String.raw`\begin{aligned}\frac{x=y}{2}&=3\\z&=4\end{aligned}`);
    expect(typeset(writeDerivation(parts), true)?.match(/<mtr>/g)).toHaveLength(3);
    expect(readDerivation(String.raw`\begin{matrix}1\\2\end{matrix}\\x=3`).lines).toHaveLength(2);
  });

  it("inserts a matrix with its first cell selected", () => {
    const matrix = structures.find((key) => key.label === "Matrix")!;
    expect(matrix.latex.slice(...matrix.slot)).toBe("a");
    expect(typeset(matrix.latex, true)).toContain("<mtable");
  });

  it("wraps a bare answer and keeps its exact LaTeX", () => {
    expect(mathAnswer(String.raw`\frac{ 1 }{2}`)).toBe(String.raw`$$\frac{ 1 }{2}$$`);
    expect(mathAnswer("sqrt(x) <= 2")).toBe(String.raw`$$\sqrt{x} \le  2$$`);
    expect(mathAnswer("a/b")).toBe(String.raw`$$\frac{a}{b}$$`);
    expect(mathAnswer("$a/b$")).toBe("$a/b$");
    expect(mathAnswer("$x^2$")).toBe("$x^2$");
    expect(mathAnswer("Answer: $x^2$")).toBe("");
  });
});

describe("safe MathML", () => {
  it("rejects malformed math and blocks trusted-only TeX", () => {
    expect(typeset(String.raw`\frac{1}{`, false)).toBeNull();
    expect(typeset(String.raw`\href{https://example.test}{x}`, false)).toBeNull();
    expect(typeset(String.raw`\url{https://example.test}`, false)).toBeNull();
    expect(typeset(String.raw`\htmlClass{x}{y}`, false)).toBeNull();
    expect(typeset(String.raw`\htmlStyle{color:red}{y}`, false)).toBeNull();
    expect(typeset(String.raw`\includegraphics{https://example.test/a.png}`, true)).toBeNull();
    expect(typeset(String.raw`\text{<script>}`, false)).toContain("&lt;script&gt;");
  });

  it("rebuilds only allowed elements, text and presentation attributes", () => {
    const mathml = "http://www.w3.org/1998/Math/MathML";
    const node = (localName: string, props: Record<string, string>, childNodes: unknown[] = [], namespaceURI = mathml) => ({
      nodeType: 1, localName, namespaceURI, childNodes,
      attributes: Object.entries(props).map(([name, value]) => ({ name, value, namespaceURI: null })),
      getAttribute: (name: string) => props[name],
    }) as unknown as Element;
    expect(sanitizeMath(node("math", { display: "block", href: "bad", "xlink:href": "bad", onclick: "bad", style: "bad" }, [
      node("mtext", {}, [{ nodeType: 3, textContent: "<em>literal</em>" }]),
      node("annotation-xml", { encoding: "text/html" }, [node("img", { src: "bad" })]),
      node("math", {}, [], "http://www.w3.org/1999/xhtml"),
    ]))).toEqual({
      tag: "math", props: { display: "block" },
      children: [{ tag: "mtext", props: {}, children: ["<em>literal</em>"] }],
    });
  });
});
