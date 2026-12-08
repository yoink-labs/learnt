import { createElement, memo, useEffect, useState, type MouseEventHandler, type ReactNode } from "react";
import { tokenizeMath } from "@learnt/protocol";
import type { EditEquation } from "./equationEdit.ts";
import { parseMath, type SafeMathNode } from "./render.ts";
import { queueTypeset } from "./typesetQueue.ts";

function mathNode(node: SafeMathNode | string, key: number): ReactNode {
  if (typeof node === "string") return node;
  return createElement(node.tag, { ...node.props, key }, node.children.map(mathNode));
}

export const Equation = memo(function Equation({ latex, display, unclosed = false, copy = false, onEdit }: {
  latex: string;
  display: boolean;
  unclosed?: boolean;
  copy?: boolean;
  onEdit?: MouseEventHandler<HTMLButtonElement>;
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
  // The status belongs to the LaTeX that was copied, not to an equation edited in place afterwards.
  const [copied, setCopied] = useState<{ latex: string; status: string }>();
  const copyStatus = copied?.latex === latex ? copied.status : "";
  const marker = display ? "$$" : "$";
  const source = marker + latex + (unclosed ? "" : marker);
  const content = tree ? mathNode(tree, 0) : (
    <span className="equation__error">
      <code>{source}</code> <span>{unclosed ? "Unclosed equation" : current || latex.length > 8_000 ? "Invalid equation" : ""}</span>
    </span>
  );
  return (
    <span className={display ? "equation equation--block" : "equation"}>
      {onEdit ? (
        <button type="button" className={tree ? "equation__typeset equation__edit" : "equation__edit"} aria-label={`Edit equation: ${latex}`}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onEdit(event);
          }}>{content}</button>
      ) : tree ? (
        <span
          className="equation__typeset"
          tabIndex={display ? 0 : undefined}
          role={display ? "region" : undefined}
          aria-label={display ? latex : undefined}
        >{content}</span>
      ) : content}
      {copy && (
        <button type="button" className="equation__copy link-btn" onClick={async () => {
          try {
            await navigator.clipboard.writeText(latex);
            setCopied({ latex, status: "Copied" });
          } catch {
            setCopied({ latex, status: "Copy failed" });
          }
        }}>{copyStatus || "Copy LaTeX"}</button>
      )}
    </span>
  );
});

export const MathText = memo(function MathText({ text, provisional = false, copy = false, selectableSource = false, onEditEquation }: {
  text: string;
  provisional?: boolean;
  copy?: boolean;
  /** Annotate rendered runs so reply selections resolve to offsets in the stored source. */
  selectableSource?: boolean;
  onEditEquation?: EditEquation;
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
        onEdit={onEditEquation && token.kind === "math" ? (event) => onEditEquation(token, event.currentTarget) : undefined}
      />
    );
    return selectableSource
      ? <span key={index} data-source-start={start} data-source-end={end} data-source-kind={token.kind}>{content}</span>
      : content;
  })}</>;
});
