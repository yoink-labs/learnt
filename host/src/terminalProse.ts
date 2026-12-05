import { parseProse, type ProseNode } from "@learnt/protocol/markdown";

/** Render using printable characters only. The caller strips controls before writing. */
export function terminalProse(text: string): string {
  const document = parseProse(text);
  const indent = (value: string, prefix: string) => value.replace(/^/gm, prefix);
  const render = (node: ProseNode): string => {
    const children = (separator = "") => "children" in node ? node.children.map(render).join(separator) : "";
    switch (node.type) {
      case "text": case "html": case "inlineCode": case "equation": return node.value;
      case "image": case "imageReference": return node.alt ?? "";
      case "break": return "\n";
      case "definition": return "";
      case "thematicBreak": return "────────────────";
      case "code": return indent(node.value, "    ");
      case "blockquote": return indent(children("\n\n"), "│ ");
      case "list": return node.children.map((item, index) => {
        const marker = node.ordered ? `${(node.start ?? 1) + index}. ` : "• ";
        return marker + render(item).replaceAll("\n", "\n" + " ".repeat(marker.length));
      }).join("\n");
      case "listItem": return children("\n");
      case "table": return children("\n");
      case "tableRow": return children(" │ ");
      case "link": case "linkReference": {
        const label = children();
        const url = document.link(node);
        return url && url !== label ? `${label} <${url}>` : label;
      }
      default: return children();
    }
  };
  return document.children.filter((node) => node.type !== "definition").map(render).join("\n\n");
}
