import { delimit, insertAt } from "@learnt/protocol";

export interface EquationTarget {
  start: number;
  end: number;
  latex: string;
  display: boolean;
  quotePrefixes?: string[];
}

export type EditEquation = (target: EquationTarget, trigger: HTMLButtonElement) => void;

export function formatEquation(latex: string, display: boolean, quotePrefixes?: string[]) {
  // Markdown strips continuation quote markers from the LaTeX it renders.
  const continuation = quotePrefixes?.filter(Boolean).at(-1) ?? "";
  const stored = quotePrefixes
    ? latex.split("\n").map((line, i) => (quotePrefixes[i] ?? continuation) + line).join("\n")
    : latex;
  return delimit(stored, display);
}

export function replaceEquation(text: string, target: EquationTarget, latex: string, display: boolean) {
  return insertAt(text, target.start, target.end, formatEquation(latex, display, target.quotePrefixes));
}
