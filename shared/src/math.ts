export type MathToken =
  | { kind: "text"; text: string }
  | { kind: "math" | "unclosed"; latex: string; display: boolean; start: number; end: number };

/** Offsets refer to the original text, including delimiters, so editors can replace just one equation. */
export function tokenizeMath(source: string, provisional = false): MathToken[] {
  const tokens: MathToken[] = [];
  let text = "";
  let open: { start: number; width: number } | undefined;

  const flush = () => {
    if (text) tokens.push({ kind: "text", text });
    text = "";
  };
  const finish = (end: number, closed: boolean) => {
    const { start, width } = open!;
    tokens.push({
      kind: closed ? "math" : "unclosed",
      latex: source.slice(start + width, closed ? end - width : end),
      display: width === 2,
      start,
      end,
    });
    open = undefined;
  };

  for (let i = 0; i < source.length;) {
    const ch = source[i]!;
    if (ch === "\\" && (source[i + 1] === "$" || source[i + 1] === "\\")) {
      if (!open) text += source[i + 1] === "$" ? "$" : "\\\\";
      i += 2;
      continue;
    }
    if (ch === "\n" && open?.width === 1) finish(i, false);
    if (ch !== "$") {
      if (!open) text += ch;
      i++;
      continue;
    }
    const width = source[i + 1] === "$" ? 2 : 1;
    if (open?.width === width) {
      finish(i + width, true);
    } else if (!open || width === 2) {
      if (open) finish(i, false);
      flush();
      open = { start: i, width };
    }
    i += width;
  }
  if (open && !provisional) finish(source.length, false);
  flush();
  return tokens;
}

export function normalizeEquation(source: string): string {
  return source.replace(/\s+/gu, "");
}

export interface EquationMatch {
  kind: "message" | "canvas";
  id: string;
  latex: string;
  display: boolean;
}
