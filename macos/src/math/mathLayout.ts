import katex from 'katex';
import { SaxesParser } from 'saxes';
import { displayLatex } from '@learnt/protocol';

export interface MathNode {
  kind: string;
  text: string;
  children: MathNode[];
  alignment?: string;
}

export function mathLayout(latex: string, display: boolean): MathNode | null {
  if (!latex.trim() || latex.length > 8000) return null;
  try {
    let blocked = false;
    const markup = katex.renderToString(displayLatex(latex, display), {
      output: 'mathml', displayMode: display, maxExpand: 200, maxSize: 20, throwOnError: true,
      trust: () => { blocked = true; return false; },
    });
    if (blocked || markup.length > 256000) return null;

    const root: MathNode = { kind: 'row', children: [], text: '' };
    const stack = [root];
    const parser = new SaxesParser();
    let count = 0;
    parser.on('opentag', (tag) => {
      if (++count > 800 || stack.length > 35) throw new Error('Math expression is too large to display');
      const node: MathNode = {
        kind: tag.name, children: [], text: '',
        ...(typeof tag.attributes.columnalign === 'string' ? { alignment: tag.attributes.columnalign } : {}),
      };
      stack.at(-1)!.children.push(node);
      stack.push(node);
    });
    parser.on('text', (text) => { stack.at(-1)!.text += text; });
    parser.on('closetag', () => { stack.pop(); });
    parser.on('error', (error) => { throw error; });
    parser.write(markup).close();
    return root;
  } catch {
    return null;
  }
}
