import { createElement, memo, useEffect, useState, type ReactNode } from "react";
import { tokenizeMath } from "@learnt/protocol";
import { parseMath, type SafeMathNode } from "./render.ts";
import { queueTypeset } from "./typesetQueue.ts";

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
  const [result, setResult] = useState<{ latex: string; display: boolean; tree: SafeMathNode | null }>();
  useEffect(() => {
    if (unclosed || latex.length > 8_000) return;
    return queueTypeset({
      latex, display,
      done: (markup) => setResult({ latex, display, tree: parseMath(markup) }),
    });
  }, [latex, display, unclosed]);
  const current = !unclosed && result?.latex === latex && result.display === display ? result : undefined;
  const tree = current?.tree;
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
          <code>{source}</code> <span>{unclosed ? "Unclosed equation" : current || latex.length > 8_000 ? "Invalid equation" : ""}</span>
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

export const MathText = memo(function MathText({ text, provisional = false, copy = false, selectableSource = false }: {
  text: string;
  provisional?: boolean;
  copy?: boolean;
  /** Annotate rendered runs so reply selections resolve to offsets in the stored source. */
  selectableSource?: boolean;
}) {
  const tokens = tokenizeMath(text, provisional);
  return <>{tokens.map((token, index) => {
    const previous = tokens[index - 1];
    const next = tokens[index + 1];
    const start = token.kind === "text" ? (previous && previous.kind !== "text" ? previous.end : 0) : token.start;
    const end = token.kind === "text" ? (next && next.kind !== "text" ? next.start : text.length) : token.end;
    const content = token.kind === "text" ? token.text : (
      <Equation
        key={token.start}
        latex={token.latex}
        display={token.display}
        unclosed={token.kind === "unclosed"}
        copy={copy && !provisional}
      />
    );
    return selectableSource
      ? <span key={index} data-source-start={start} data-source-end={end} data-source-kind={token.kind}>{content}</span>
      : content;
  })}</>;
});
