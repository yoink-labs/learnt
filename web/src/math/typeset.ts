import katex from "katex";
import { displayLatex } from "@learnt/protocol";

export function typeset(latex: string, display: boolean): string | null {
  if (!latex.trim() || latex.length > 8_000) return null;
  let blocked = false;
  try {
    const result = katex.renderToString(displayLatex(latex, display), {
      output: "mathml",
      displayMode: display,
      throwOnError: true,
      strict: "ignore",
      maxExpand: 200,
      maxSize: 20,
      trust: () => {
        blocked = true;
        return false;
      },
    });
    return blocked || result.length > 256_000 ? null : result;
  } catch {
    return null;
  }
}
