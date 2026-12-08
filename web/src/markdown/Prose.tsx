import { createElement, memo, useMemo, type ReactNode } from "react";
import { parseProse, type ProseNode, type Prose as Document } from "@learnt/protocol/markdown";
import { Equation } from "../math/MathText.tsx";
import type { EditEquation } from "../math/equationEdit.ts";
import "./prose.css";

interface Props {
  text: string;
  provisional?: boolean;
  copy?: boolean;
  selectableSource?: boolean;
  onEditEquation?: EditEquation;
  /** Use phrasing elements in existing headings, controls, and short labels. */
  compact?: boolean;
}

export const Prose = memo(function Prose({ text, provisional, copy, selectableSource, compact, onEditEquation }: Props) {
  const document = useMemo(() => parseProse(text), [text]);
  const render = (node: ProseNode, key: number): ReactNode => {
    const tag = (name: string, children: ReactNode, props = {}) => createElement(name, { key, ...props }, children);
    const children = () => "children" in node ? node.children.map(render) : null;
    const source = (content: ReactNode, kind: string) => selectableSource && node.position
      ? tag("span", content, { "data-source-start": node.position.start.offset, "data-source-end": node.position.end.offset, "data-source-kind": kind })
      : tag("span", content);
    const block = (name: string, content: ReactNode, props = {}) =>
      compact ? tag("span", content, { className: "prose__compact-block" }) : tag(name, content, props);

    switch (node.type) {
      case "text": case "html": return source(node.value, "text");
      case "paragraph": return block("p", children());
      case "heading": return block(`h${node.depth}`, children());
      case "strong": return tag("strong", children());
      case "emphasis": return tag("em", children());
      case "break": return tag("br", null);
      case "thematicBreak": return block("hr", null);
      case "blockquote": return block("blockquote", children());
      case "list": return block(node.ordered ? "ol" : "ul", children(), node.ordered ? { start: node.start } : {});
      case "listItem": return block("li", children());
      case "inlineCode": return tag("code", source(node.value, "atomic"));
      case "code": return block("pre", tag("code", source(node.value, "atomic")));
      case "image": case "imageReference": return source(node.alt, "atomic");
      case "equation": return source(provisional && node.unclosed ? node.value : <Equation latex={node.latex} display={node.display}
        unclosed={node.unclosed} copy={copy && !provisional}
        onEdit={onEditEquation && !node.unclosed ? (event) => {
          const { latex, display, value, position } = node;
          const width = display ? 2 : 1;
          const stored = value.slice(width, -width);
          const lines = latex.split("\n");
          const quotePrefixes = stored === latex ? undefined : stored.split("\n").map((line, i) =>
            line.slice(0, line.length - lines[i]!.length));
          onEditEquation({ start: position.start.offset!, end: position.end.offset!, latex, display, quotePrefixes }, event.currentTarget);
        } : undefined} />, "atomic");
      case "link": case "linkReference": {
        const href = compact ? undefined : document.link(node);
        return href ? tag("a", children(), { href, target: "_blank", rel: "noopener noreferrer" }) : tag("span", children());
      }
      case "table": return compact ? block("span", children()) : renderTable(node, key, render);
      case "tableRow": return block("tr", children());
      case "tableCell": return block("td", children());
      case "definition": return null;
    }
  };
  return createElement(compact ? "span" : "div", { className: "prose" }, document.children.map(render));
});

function renderTable(node: Extract<Document["children"][number], { type: "table" }>, key: number,
  render: (node: ProseNode, key: number) => ReactNode) {
  const [header, ...rows] = node.children;
  const cells = (row: typeof header, title: boolean) => row?.children.map((cell, column) =>
    createElement(title ? "th" : "td", { key: column, scope: title ? "col" : undefined,
      style: { textAlign: node.align?.[column] ?? undefined } }, cell.children.map(render)));
  return <div key={key} className="prose__scroll" tabIndex={0} role="region" aria-label="Table">
    <table>
      <thead><tr>{cells(header, true)}</tr></thead>
      <tbody>{rows.map((row, index) => <tr key={index}>{cells(row, false)}</tr>)}</tbody>
    </table>
  </div>;
}
