import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { gfmTable } from "micromark-extension-gfm-table";
import { tokenizeMath } from "./math.ts";
import type { Root, RootContent, PhrasingContent } from "mdast";

interface Math {
  type: "equation";
  value: string;
  latex: string;
  display: boolean;
  unclosed: boolean;
  position: NonNullable<Root["position"]>;
}

declare module "mdast" {
  interface PhrasingContentMap { equation: Math }
  interface RootContentMap { equation: Math }
}

export type ProseNode = RootContent;
export interface Prose {
  children: ProseNode[];
  link(node: Extract<ProseNode, { type: "link" | "linkReference" }>): string | undefined;
}

const options = { extensions: [gfmTable()], mdastExtensions: [gfmTableFromMarkdown()] };

const startOf = (node: ProseNode) => node.position!.start.offset!;
const endOf = (node: ProseNode) => node.position!.end.offset!;

export function safeProseLink(url: string): string | undefined {
  // Require an explicit web scheme, and reject URL forms interpreted differently by clients.
  if (/[\s\\\u0000-\u001f\u007f-\u009f]/u.test(url)) return;
  if (/^https?:\/\/(?:\[[a-f0-9:.]+\]|[^/?#:@]+)(?::[0-9]{1,5})?(?=[/?#]|$)/iu.test(url)) return url;
}

export function parseProse(source: string): Prose {
  let root = fromMarkdown(source, options);
  if (source.includes("$")) {
    // Let Markdown identify literal regions first, including indented and tilde fences.
    // Then reserve equations before emphasis, table pipes and other Markdown syntax see LaTeX.
    const literal: [number, number][] = [];
    const values: string[] = [];
    function collect(node: Root | ProseNode) {
      switch (node.type) {
        case "text": values.push(node.value); return;
        case "code": case "inlineCode": case "html": case "definition": case "image": case "imageReference":
          literal.push([startOf(node), endOf(node)]);
          return;
        case "link": case "linkReference": {
          const last = node.children.at(-1);
          literal.push([last ? endOf(last) : startOf(node), endOf(node)]);
          break;
        }
      }
      if ("children" in node) node.children.forEach(collect);
    }
    collect(root);
    literal.sort(([a], [b]) => a - b);
    const scan: string[] = [];
    let cursor = 0;
    for (const [start, end] of literal) {
      if (end <= cursor) continue;
      scan.push(source.slice(cursor, Math.max(cursor, start)), source.slice(Math.max(cursor, start), end).replace(/[^\r\n]/g, " "));
      cursor = end;
    }
    scan.push(source.slice(cursor));

    const equations = tokenizeMath(scan.join("")).filter((token) => token.kind !== "text");
    // A same-width marker keeps mdast's UTF-16 offsets in the stored source.
    const occupied = new Set((source + values.join("")).match(/[\ue000-\uf8ff]/g));
    let marker = "\ue000";
    while (occupied.has(marker)) marker = String.fromCharCode(marker.charCodeAt(0) + 1);
    if (equations.length) {
      const masked: string[] = [];
      cursor = 0;
      for (const { start, end } of equations) {
        masked.push(source.slice(cursor, start), marker.repeat(end - start));
        cursor = end;
      }
      masked.push(source.slice(cursor));
      root = fromMarkdown(masked.join(""), options);
      let equation = 0;
      function restore(node: ProseNode, quotes: number): ProseNode[] {
        if ("children" in node) {
          const depth = quotes + (node.type === "blockquote" ? 1 : 0);
          const children = node.children.flatMap((child) => restore(child, depth));
          // The transformation replaces text with other phrasing nodes, preserving the parent grammar.
          Object.assign(node, { children });
        }
        if (node.type !== "text" || !node.value.includes(marker)) return [node];
        const pieces: PhrasingContent[] = [];
        let offset = startOf(node);
        let value = node.value;
        const position = (start: number, end: number) => ({
          start: { ...node.position!.start, offset: start },
          end: { ...node.position!.end, offset: end },
        });
        while (value.includes(marker)) {
          while (equations[equation] && equations[equation]!.start < offset) equation++;
          const token = equations[equation];
          if (!token || token.start >= endOf(node)) break;
          const index = value.indexOf(marker);
          if (index) pieces.push({ type: "text", value: value.slice(0, index), position: position(offset, token.start) });
          const raw = source.slice(token.start, token.end);
          const width = token.display ? 2 : 1;
          const unclosed = token.kind === "unclosed";
          const latex = raw.slice(width, unclosed ? undefined : -width);
          // In a quoted display equation the stored lines still include their Markdown quote markers.
          const formula = quotes ? latex.replace(new RegExp(`\\n(?:[ \\t]*>[ \\t]?){1,${quotes}}`, "g"), "\n") : latex;
          pieces.push({ type: "equation", value: raw, latex: formula, display: token.display,
            unclosed, position: position(token.start, token.end) });
          offset = token.end;
          value = value.slice(index + token.end - token.start);
        }
        if (value) pieces.push({ type: "text", value, position: position(offset, endOf(node)) });
        return pieces;
      }
      root.children = root.children.flatMap((node) => restore(node, 0));
    }
  }
  const definitions = new Map<string, string>();
  function collectDefinitions(node: Root | ProseNode) {
    if (node.type === "definition" && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
    if ("children" in node) node.children.forEach(collectDefinitions);
  }
  collectDefinitions(root);
  return {
    children: root.children,
    link(node) {
      const url = node.type === "link" ? node.url : definitions.get(node.identifier);
      return url === undefined ? undefined : safeProseLink(url);
    },
  };
}

/** Visible text for previews and SVG labels that must fit on one line. */
export function plainProse(source: string): string {
  function text(node: ProseNode): string {
    switch (node.type) {
      case "definition": return "";
      case "image": case "imageReference": return node.alt ?? "";
      case "break": case "thematicBreak": return " ";
      default:
        if ("value" in node) return node.value;
        if ("children" in node) return node.children.map(text)
          .join(["list", "listItem", "blockquote", "table", "tableRow"].includes(node.type) ? " " : "");
        return "";
    }
  }
  return parseProse(source).children.map(text).join(" ").replace(/\s+/g, " ").trim();
}
