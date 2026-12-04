import { tokenizeMath } from "@learnt/protocol";

export const structures = [
  { label: "Fraction", glyph: "a⁄b", latex: "\\frac{a}{b}", slot: [6, 7] },
  { label: "Integral", glyph: "∫", latex: "\\int_{0}^{1} x\\,dx", slot: [6, 7] },
  { label: "Superscript", glyph: "xⁿ", latex: "^{n}", slot: [2, 3] },
  { label: "Subscript", glyph: "xᵢ", latex: "_{i}", slot: [2, 3] },
  { label: "Square root", glyph: "√", latex: "\\sqrt{x}", slot: [6, 7] },
  { label: "Matrix", glyph: "▦", latex: "\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}", slot: [15, 16] },
  { label: "Sum", glyph: "∑", latex: "\\sum_{i=1}^{n} x_i", slot: [6, 9] },
] as const;

const ALIGNED = /^(\s*\\begin\{aligned\})([\s\S]*)(\\end\{aligned\}\s*)$/;

/** Ignore markers inside groups and nested environments such as matrices. */
function* topLevelMarkers(latex: string) {
  let depth = 0;
  let environments = 0;
  for (const match of latex.matchAll(/\\(?:begin\{[^{}]+\}|end\{[^{}]+\}|[\s\S])|[{}&=]/g)) {
    const marker = match[0];
    if (marker === "{") depth++;
    else if (marker === "}") depth--;
    else if (marker.startsWith("\\begin{")) environments++;
    else if (marker.startsWith("\\end{")) environments--;
    else if (depth === 0 && environments === 0) yield { marker, index: match.index };
  }
}

export function readDerivation(latex: string) {
  const aligned = ALIGNED.exec(latex);
  const body = aligned?.[2] ?? latex;
  let start = 0;
  const lines: string[] = [];
  for (const { marker, index } of topLevelMarkers(body)) {
    if (marker !== "\\\\") continue;
    lines.push(body.slice(start, index));
    start = index + marker.length;
  }
  lines.push(body.slice(start));
  return { lines, prefix: aligned?.[1] ?? "", suffix: aligned?.[3] ?? "" };
}

export function writeDerivation(parts: ReturnType<typeof readDerivation>, lines = parts.lines): string {
  return parts.prefix + lines.join("\\\\") + parts.suffix;
}

export function displayLatex(latex: string, display: boolean): string {
  if (!display) return latex;
  const parts = readDerivation(latex);
  if (parts.prefix || parts.lines.length === 1) return latex;
  const lines = parts.lines.map((line) => {
    let equals: number | undefined;
    for (const { marker, index } of topLevelMarkers(line)) {
      if (marker === "&") return line;
      if (marker === "=") equals ??= index;
    }
    return equals === undefined ? line : line.slice(0, equals) + "&" + line.slice(equals);
  });
  return "\\begin{aligned}" + lines.join("\\\\") + "\\end{aligned}";
}

export function equationAt(text: string, start: number, end: number) {
  const token = tokenizeMath(text).find((token) => token.kind !== "text" && token.start <= start && token.end >= end);
  if (token && token.kind !== "text") return token;
  return { start, end, latex: text.slice(start, end), display: false };
}

export function delimit(latex: string, display: boolean): string {
  const marker = display ? "$$" : "$";
  return marker + latex + marker;
}

export function mathAnswer(text: string): string {
  const source = text.trim();
  const tokens = tokenizeMath(source);
  if (tokens.length === 1 && tokens[0]?.kind === "math") return source;
  if (tokens.some((token) => token.kind !== "text")) return "";
  // Explicit LaTeX is already in the storage format. Translate common bare answer shorthand.
  if (source.includes("\\")) return delimit(source, true);
  let latex = source.replace(/<=/g, "\\le ").replace(/\bsqrt\(([^()]*)\)/g, "\\sqrt{$1}");
  const fraction = /^([+-]?(?:\d+(?:\.\d+)?|[a-zA-Z]))\s*\/\s*([+-]?(?:\d+(?:\.\d+)?|[a-zA-Z]))$/.exec(latex);
  if (fraction) latex = `\\frac{${fraction[1]}}{${fraction[2]}}`;
  return delimit(latex, true);
}

export function insertAt(text: string, start: number, end: number, latex: string, slot?: readonly [number, number]) {
  return {
    text: text.slice(0, start) + latex + text.slice(end),
    start: start + (slot?.[0] ?? latex.length),
    end: start + (slot?.[1] ?? latex.length),
  };
}
