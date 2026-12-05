// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { parseProse } from "@learnt/protocol/markdown";
import { quotedPassage, replySelectionRange } from "../discussion.ts";
import { Prose } from "../markdown/Prose.tsx";

function render(text: string, provisional = false) {
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(<Prose text={text} provisional={provisional} selectableSource />);
  return root;
}

describe("tutor prose", () => {
  it("formats common Markdown and keeps math and code separate", () => {
    const root = render([
      "# Fractions", "", "Use **equal** parts and *compare* $a_i + b_j$ with `$literal$`.",
      "", "1. First", "   - Nested", "", "> A check", "",
      "| Expression | Result |", "| --- | ---: |", "| $|x|$ | 2 |", "",
      "$$\\frac{1}{2}$$", "", "~~~js", "const price = '$5';", "~~~",
    ].join("\n"));
    expect(root.querySelector("h1")?.textContent).toBe("Fractions");
    expect(root.querySelector("strong")?.textContent).toBe("equal");
    expect(root.querySelector("em")?.textContent).toBe("compare");
    expect(root.querySelector("ol li ul li")?.textContent).toBe("Nested");
    expect(root.querySelector("blockquote")?.textContent).toBe("A check");
    expect(root.querySelectorAll("table th")).toHaveLength(2);
    expect(root.querySelectorAll("table td")).toHaveLength(2);
    expect(root.querySelectorAll(".equation")).toHaveLength(3);
    expect(root.querySelector(".equation--block")?.textContent).toContain("\\frac{1}{2}");
    expect(root.querySelector("p > code")?.textContent).toBe("$literal$");
    expect(root.querySelector("pre code")?.textContent).toBe("const price = '$5';");
  });

  it("keeps the Markdown quote separate from the LaTeX inside it", () => {
    const root = render("> $$\n> x > y\n> $$");
    expect(root.querySelector("blockquote .equation--block code")?.textContent).toBe("$$\nx > y\n$$");
  });

  it("renders only safe links and never constructs HTML or remote media", () => {
    const root = render([
      "[source][ref] [unsafe](javascript:alert%281%29) [file](file:///etc/passwd)",
      "[wrong](//example.test) [credentials](https://name@example.test)",
      "![Diagram](https://example.test/track.gif) <img src='https://example.test/track.png' onerror='alert(1)'>",
      "", "[ref]: https://example.test/guide",
    ].join("\n"));
    expect([...root.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual(["https://example.test/guide"]);
    expect(root.querySelector("img")).toBeNull();
    expect(root.textContent).toContain("Diagram");
    expect(root.textContent).toContain("<img");
  });

  it("keeps incomplete streaming math visible and treats partial code as literal", () => {
    const before = render("## Steps\n\n**Compare** $x", true);
    expect(before.querySelector("h2")?.textContent).toBe("Steps");
    expect(before.querySelector("strong")?.textContent).toBe("Compare");
    expect(before.textContent).toContain("$x");
    expect(before.textContent).not.toContain("Unclosed equation");
    const after = render("## Steps\n\n**Compare** $x^2$\n\n```js\nconst pattern = '$x", true);
    expect(after.querySelectorAll(".equation")).toHaveLength(1);
    expect(after.querySelector("pre code")?.textContent).toBe("const pattern = '$x");
  });

  it("accepts stored currency, fenced and indented code, and literal escaped dollars", () => {
    const root = render("Costs $5 and $10. Write \\$x and $y$.\n\n    $raw$\n\n```sh\n$HOME\n```");
    expect(root.querySelector("p")?.textContent).toContain("Costs $5 and $10. Write $x");
    expect(root.querySelectorAll(".equation")).toHaveLength(1);
    expect([...root.querySelectorAll("pre code")].map((node) => node.textContent)).toEqual(["$raw$", "$HOME"]);
  });

  it("quotes the visible words while keeping Markdown source boundaries", () => {
    const source = "First, **check the units** before submitting.";
    const root = render(source);
    const [before, bold, after] = [...root.querySelectorAll("[data-source-start]")].map((run) => run.firstChild!);
    const range = document.createRange();
    range.setStart(before!, before!.textContent!.length);
    range.setEnd(after!, 0);
    const word = replySelectionRange(root, range, source);
    expect(source.slice(word.start, word.end)).toBe("check the units");

    range.setStart(bold!, 10);
    range.setEnd(after!, 7);
    const { start, end } = replySelectionRange(root, range, source);
    expect(source.slice(start, end)).toBe("units** before");
    expect(quotedPassage("reply", source, start, end, range.toString())?.preview).toBe("units before");
  });

  it("maps a formatted selection back to the original source including escaped entities and math", () => {
    const source = "### Reply\n\n**Repeat** then **Repeat** &amp; $x$";
    const root = render(source);
    const word = root.querySelectorAll("strong [data-source-start]")[1]!.firstChild!;
    const text = root.querySelector(".equation")!.parentElement!.previousSibling!.firstChild!;
    const range = document.createRange();
    range.setStart(word, 1);
    range.setEnd(text, 2);
    const { start, end } = replySelectionRange(root, range, source);
    expect(source.slice(start, end)).toBe("epeat** &amp;");
    range.setEnd(root.querySelector(".equation code")!.firstChild!, 1);
    const mathRange = replySelectionRange(root, range, source);
    expect(source.slice(mathRange.start, mathRange.end)).toBe("epeat** &amp; $x$");
    expect(parseProse(source).children[1]?.position?.end.offset).toBe(source.length);
  });
});
