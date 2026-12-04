const MATHML = "http://www.w3.org/1998/Math/MathML";
const elements = new Set(`
  math semantics annotation mrow mi mn mo mtext mspace ms mfrac msqrt mroot mstyle
  merror mpadded mphantom mfenced menclose msub msup msubsup munder mover munderover
  mmultiscripts mprescripts none mtable mtr mtd mlabeledtr
`.trim().split(/\s+/));

const attributes = new Set(`
  display displaystyle scriptlevel mathvariant mathsize stretchy symmetric movablelimits largeop
  accent accentunder fence separator form lspace rspace width height depth voffset lspace
  minsize maxsize linethickness columnalign columnspacing rowalign rowspacing columnlines
  rowlines rowspan columnspan notation encoding
`.trim().split(/\s+/));

export interface SafeMathNode {
  tag: string;
  props: Record<string, string>;
  children: (SafeMathNode | string)[];
}

/** Rebuild a narrow MathML tree. Links, embedded HTML, event handlers and styles have no representation here. */
export function sanitizeMath(node: Element, depth = 0): SafeMathNode | null {
  if (depth > 128) throw new RangeError("Equation nesting limit exceeded");
  if (node.namespaceURI !== MATHML || !elements.has(node.localName)) return null;
  if (node.localName === "annotation" && node.getAttribute("encoding") !== "application/x-tex") return null;
  const props: Record<string, string> = {};
  for (const attr of Array.from(node.attributes)) {
    if (attr.namespaceURI === null && attributes.has(attr.name)) props[attr.name] = attr.value;
  }
  const children: SafeMathNode["children"] = [];
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === 3) children.push(child.textContent ?? "");
    if (child.nodeType === 1 && node.localName !== "annotation") {
      const safe = sanitizeMath(child as Element, depth + 1);
      if (safe) children.push(safe);
    }
  }
  return { tag: node.localName, props, children };
}

export function parseMath(markup: string | null): SafeMathNode | null {
  if (!markup) return null;
  try {
    const xml = new DOMParser().parseFromString(markup, "application/xml");
    const math = xml.documentElement.firstElementChild;
    return xml.documentElement.localName === "span" && math?.localName === "math" ? sanitizeMath(math) : null;
  } catch {
    return null;
  }
}
