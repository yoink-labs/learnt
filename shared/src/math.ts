export type MathToken =
  | { kind: "text"; text: string }
  | { kind: "math" | "unclosed"; latex: string; display: boolean; start: number; end: number };

const isSpace = (ch: string | undefined) => ch !== undefined && /\s/.test(ch);
const isDigit = (ch: string | undefined) => ch !== undefined && /\d/.test(ch);

function isClosingInlineDollar(source: string, index: number, openStart: number): boolean {
  return index > openStart + 1 && !isSpace(source[index - 1]) && !isDigit(source[index + 1]);
}

/** Check whether a `$` followed by a digit has a valid closing `$` on the same line (vs currency like `$5 and $10`). */
function hasInlineCloser(source: string, openStart: number): boolean {
  for (let j = openStart + 1; j < source.length;) {
    const c = source[j]!;
    if (c === "\\" && (source[j + 1] === "$" || source[j + 1] === "\\")) {
      j += 2;
      continue;
    }
    if (c === "\n" || c === "`") return false;
    if (c === "$") {
      if (source[j + 1] === "$") return false;
      return isClosingInlineDollar(source, j, openStart);
    }
    j++;
  }
  return false;
}

function skipCode(source: string, start: number, provisional: boolean, closers: Map<number, number>): number {
  let ticks = 0;
  while (source[start + ticks] === "`") ticks++;
  const atLineStart = start === 0 || source[start - 1] === "\n";
  if (ticks >= 3 && atLineStart) {
    let i = source.indexOf("\n", start + ticks);
    while (i !== -1) {
      const lineStart = i + 1;
      let run = 0;
      while (source[lineStart + run] === "`") run++;
      if (run >= ticks) {
        const end = source.indexOf("\n", lineStart + run);
        return end === -1 ? source.length : end + 1;
      }
      i = source.indexOf("\n", lineStart);
    }
    return source.length;
  }
  return closers.get(start) ?? (provisional ? source.length : start + ticks);
}

/** Offsets refer to the original text, including delimiters, so editors can replace just one equation. */
export function tokenizeMath(source: string, provisional = false): MathToken[] {
  const tokens: MathToken[] = [];
  let closers: Map<number, number> | undefined;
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
    if (!open && ch === "`") {
      if (!closers) {
        closers = new Map();
        const previous = new Map<number, number>();
        for (const run of source.matchAll(/`+/g)) {
          const width = run[0].length;
          const prior = previous.get(width);
          if (prior !== undefined) closers.set(prior, run.index + width);
          previous.set(width, run.index);
        }
      }
      const end = skipCode(source, i, provisional, closers);
      text += source.slice(i, end);
      i = end;
      continue;
    }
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
      if (width === 2 || isClosingInlineDollar(source, i, open.start)) {
        finish(i + width, true);
        i += width;
        continue;
      }
      // Inline `$` cannot close here (e.g. preceded by space or followed by digit); keep scanning.
      i += width;
      continue;
    }
    if (!open || width === 2) {
      if (width === 1) {
        const next = source[i + 1];
        if ((!next && !provisional) || isSpace(next) || (isDigit(next) && !hasInlineCloser(source, i))) {
          text += "$";
          i++;
          continue;
        }
      }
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
  kind: "message" | "canvas" | "notebook";
  id: string;
  latex: string;
  display: boolean;
}

export interface LibraryEquationMatch extends EquationMatch {
  lessonId: string;
  lessonTitle: string;
}
