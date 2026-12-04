import { createElement, memo, useMemo, useState, type ReactNode } from "react";
import { tokenizeMath } from "@learnt/protocol";
import { sanitizeMath, typeset, type SafeMathNode } from "./render.ts";

function mathNode(node: SafeMathNode | string, key: number): ReactNode {
  if (typeof node === "string") return node;
  return createElement(node.tag, { ...node.props, key }, node.children.map(mathNode));
}

export const Equation = memo(function Equation({ latex, display, unclosed = false, copy = false }: {
  latex: string;
  display: boolean;
  unclosed?: boolean;
  copy?: boolean;
}) {
  const tree = useMemo(() => {
    const markup = unclosed ? null : typeset(latex, display);
    if (!markup) return null;
    const math = new DOMParser().parseFromString(markup, "application/xml").documentElement.firstElementChild;
    return math?.localName === "math" ? sanitizeMath(math) : null;
  }, [latex, display, unclosed]);
  const [copyStatus, setCopyStatus] = useState("");
  const marker = display ? "$$" : "$";
  const source = marker + latex + (unclosed ? "" : marker);
  return (
    <span className={display ? "equation equation--block" : "equation"}>
      {tree ? (
        <span
          className="equation__typeset"
          tabIndex={display ? 0 : undefined}
          role={display ? "region" : undefined}
          aria-label={display ? latex : undefined}
        >{mathNode(tree, 0)}</span>
      ) : (
        <span className="equation__error">
          <code>{source}</code> <span>{unclosed ? "Unclosed equation" : "Invalid equation"}</span>
        </span>
      )}
      {copy && (
        <button type="button" className="equation__copy link-btn" onClick={async () => {
          try {
            await navigator.clipboard.writeText(latex);
            setCopyStatus("Copied");
          } catch {
            setCopyStatus("Copy failed");
          }
        }}>{copyStatus || "Copy LaTeX"}</button>
      )}
    </span>
  );
});

export const MathText = memo(function MathText({ text, provisional = false, copy = false }: {
  text: string;
  provisional?: boolean;
  copy?: boolean;
}) {
  return (
    <>{tokenizeMath(text, provisional).map((token) => token.kind === "text" ? token.text : (
      <Equation
        key={token.start}
        latex={token.latex}
        display={token.display}
        unclosed={token.kind === "unclosed"}
        copy={copy && !provisional}
      />
    ))}</>
  );
});
