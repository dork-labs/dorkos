/**
 * What a published doc reads beyond GFM, to look as it does in the Blintz
 * editor (spec `publish-and-share` §5.4): frontmatter (dropped), math (KaTeX,
 * to MathML only), callouts (`:::callout{tone="…"}`), and wiki links (shown as
 * text). Each becomes HTML the renderer's allow-list then cleans; nothing here
 * widens what a page can run.
 *
 * - **Frontmatter** (`---` YAML or `+++` TOML at the top) is never shown.
 * - **Math** (`$…$`, `$$…$$`) is rendered once by KaTeX with `output:
 *   'mathml'`, `trust: false` and a fresh macro table per formula, then parsed
 *   back into a tree so the allow-list judges every element and attribute;
 *   KaTeX's string is never passed through. MathML needs no KaTeX stylesheet or
 *   fonts. A formula that defines its own macros (`\def`, `\newcommand` and
 *   the like), one KaTeX cannot read, or one past the per-doc budgets
 *   ({@link MATH_BUDGET}, {@link MATH_OUTPUT_BUDGET}) shows as its source in
 *   code. Without its own macros, a formula's output grows with its length; a
 *   macro of its own can grow it a thousandfold.
 * - **Directives** are Blintz's grammar: block directives only (`::name` and
 *   `:::name`, never inline `:name`), so text such as `:smile:` stays text.
 *   Only `callout` is known, with a fixed list of tones; any other directive,
 *   and any attribute, renders as a plain quote, never as a class or id taken
 *   from the doc.
 * - **Wiki links** (`[[Page]]`, `[[Page|label]]`) are a link only inside
 *   DorkOS; on a page they are their label in a span, never a link.
 * - **Mermaid** stays a code block: drawing it needs a browser at publish.
 *
 * @module services/publishing/doc-blocks
 */
import type { Element, ElementContent, Nodes, Properties, Root } from 'hast';
import { fromHtml } from 'hast-util-from-html';
import katex from 'katex';
import { directiveFromMarkdown } from 'mdast-util-directive';
import { frontmatterFromMarkdown } from 'mdast-util-frontmatter';
import { mathFromMarkdown } from 'mdast-util-math';
import type { Handler, State } from 'mdast-util-to-hast';
import { directive } from 'micromark-extension-directive';
import { frontmatter } from 'micromark-extension-frontmatter';
import { math } from 'micromark-extension-math';

/**
 * The most characters of math one doc renders; past it, formulas show as source.
 *
 * @internal Exported for testing.
 */
export const MATH_BUDGET = 32_000;

/**
 * The most characters one formula may hold to be rendered.
 *
 * @internal Exported for testing.
 */
export const MATH_FORMULA_MAX = 4_000;

/** The most characters of MathML one doc's formulas may make; past it, formulas show as source. */
const MATH_OUTPUT_BUDGET = 512 * 1024;

/** A formula that defines a macro of its own: its output has no bound, so it is shown as source. */
const DEFINES_MACRO =
  /\\(?:[gex]?def|let|futurelet|global|(?:re|provide)?newcommand|(?:re)?newenvironment|DeclareMathOperator)(?![A-Za-z])/;

/**
 * The callout tones a doc may name; any other is a note.
 *
 * @internal Exported for testing.
 */
export const CALLOUT_TONES = ['note', 'info', 'tip', 'warn', 'danger'] as const;

/** The classes the renderer writes, and the only ones the allow-list keeps. */
export const BLOCK_CLASSES = {
  callout: ['callout', ...CALLOUT_TONES.map((tone) => `callout-${tone}`)],
  calloutTitle: 'callout-title',
  math: ['math', 'math-inline', 'math-display'],
  wikiLink: 'wiki-link',
} as const;

const FRONTMATTER = ['yaml', 'toml'] as const;

/** The syntax extensions, in the order the parser takes them. */
export const BLOCK_SYNTAX = [frontmatter([...FRONTMATTER]), math(), { flow: directive().flow }];

/** The tree extensions that match {@link BLOCK_SYNTAX}. */
export const BLOCK_TREES = [
  frontmatterFromMarkdown([...FRONTMATTER]),
  mathFromMarkdown(),
  directiveFromMarkdown(),
];

/** A run of digits with a unit, as MathML writes a length. */
const LENGTH = String.raw`[+-]?\d{1,4}(?:\.\d{1,4})?(?:em|ex|%|pt|mu)?`;
const ONE_LENGTH = new RegExp(`^${LENGTH}$`);
const LENGTHS = new RegExp(`^${LENGTH}(?: ${LENGTH})*$`);
const ALIGNS = /^(?:left|center|right)(?: (?:left|center|right))*$/;
const LINES = /^(?:none|solid|dashed)(?: (?:none|solid|dashed))*$/;
const NOTATIONS =
  /^(?:box|roundedbox|circle|left|right|top|bottom|updiagonalstrike|downdiagonalstrike|verticalstrike|horizontalstrike|updiagonalarrow|phasorangle|actuarial|madruwb|longdiv)(?: (?:box|roundedbox|circle|left|right|top|bottom|updiagonalstrike|downdiagonalstrike|verticalstrike|horizontalstrike|updiagonalarrow|phasorangle|actuarial|madruwb|longdiv))*$/;
const TRUE_FALSE = ['true', 'false'] as const;
const VARIANTS = [
  'normal',
  'bold',
  'italic',
  'bold-italic',
  'double-struck',
  'bold-fraktur',
  'script',
  'bold-script',
  'fraktur',
  'sans-serif',
  'bold-sans-serif',
  'sans-serif-italic',
  'sans-serif-bold-italic',
  'monospace',
] as const;

/**
 * The MathML KaTeX writes, element by element, each attribute with the values
 * it may hold. No `href`, no colour, no `style`, and no `annotation-xml`
 * (which may hold HTML); every element sits inside `<math>`.
 */
export const MATHML_ATTRIBUTES: Record<string, Array<[string, ...Array<string | RegExp>]>> = {
  math: [
    ['xmlns', 'http://www.w3.org/1998/Math/MathML'],
    ['display', 'block', 'inline'],
  ],
  semantics: [],
  annotation: [['encoding', 'application/x-tex']],
  mrow: [],
  mi: [['mathvariant', ...VARIANTS]],
  mn: [['mathvariant', ...VARIANTS]],
  mtext: [['mathvariant', ...VARIANTS]],
  ms: [],
  mo: [
    ['fence', ...TRUE_FALSE],
    ['stretchy', ...TRUE_FALSE],
    ['symmetric', ...TRUE_FALSE],
    ['largeop', ...TRUE_FALSE],
    ['movablelimits', ...TRUE_FALSE],
    ['accent', ...TRUE_FALSE],
    ['separator', ...TRUE_FALSE],
    ['lspace', ONE_LENGTH],
    ['rspace', ONE_LENGTH],
    ['minsize', ONE_LENGTH],
    ['maxsize', ONE_LENGTH],
    ['mathvariant', ...VARIANTS],
  ],
  mspace: [
    ['width', ONE_LENGTH],
    ['height', ONE_LENGTH],
    ['depth', ONE_LENGTH],
  ],
  mstyle: [
    ['scriptlevel', /^[+-]?\d$/],
    ['displaystyle', ...TRUE_FALSE],
  ],
  mpadded: [
    ['width', ONE_LENGTH],
    ['height', ONE_LENGTH],
    ['depth', ONE_LENGTH],
    ['lspace', ONE_LENGTH],
    ['voffset', ONE_LENGTH],
  ],
  mphantom: [],
  mfrac: [['linethickness', ONE_LENGTH]],
  msqrt: [],
  mroot: [],
  msub: [],
  msup: [],
  msubsup: [],
  munder: [['accentunder', ...TRUE_FALSE]],
  mover: [['accent', ...TRUE_FALSE]],
  munderover: [
    ['accent', ...TRUE_FALSE],
    ['accentunder', ...TRUE_FALSE],
  ],
  mmultiscripts: [],
  mprescripts: [],
  none: [],
  menclose: [['notation', NOTATIONS]],
  mtable: [
    ['width', ONE_LENGTH],
    ['rowspacing', LENGTHS],
    ['columnspacing', LENGTHS],
    ['columnalign', ALIGNS],
    ['rowlines', LINES],
    ['columnlines', LINES],
  ],
  mtr: [['columnalign', ALIGNS]],
  mtd: [
    ['width', ONE_LENGTH],
    ['columnalign', ALIGNS],
  ],
};

/** What one doc's formulas may still use: characters of source, and of MathML made. */
type MathBudget = { source: number; output: number };

/** One element. */
function el(tagName: string, properties: Properties, children: ElementContent[] = []): Element {
  return { type: 'element', tagName, properties, children };
}

/** A formula shown as its source: what a formula KaTeX cannot read, or past the budget, becomes. */
function mathSource(tex: string, display: boolean): Element {
  const code = el('code', { className: ['language-math'] }, [{ type: 'text', value: tex }]);
  return display ? el('pre', {}, [code]) : code;
}

/** The `<math>` element in a tree, or `undefined`. */
function findMath(node: Nodes): Element | undefined {
  if (node.type === 'element' && node.tagName === 'math') return node;
  if (!('children' in node)) return undefined;
  for (const child of node.children) {
    const found = findMath(child);
    if (found) return found;
  }
  return undefined;
}

/**
 * One formula as MathML, inside the renderer's own wrapper.
 *
 * @param tex - The formula's source.
 * @param display - Whether it is a display block (`$$`).
 * @param budget - What this doc's formulas may still use.
 */
function renderMath(tex: string, display: boolean, budget: MathBudget): Element {
  const over = tex.length > MATH_FORMULA_MAX || tex.length > budget.source || budget.output <= 0;
  if (over || DEFINES_MACRO.test(tex)) return mathSource(tex, display);
  budget.source -= tex.length;
  let markup: string;
  try {
    markup = katex.renderToString(tex, {
      displayMode: display,
      output: 'mathml',
      throwOnError: true,
      trust: false,
      strict: 'ignore',
      maxExpand: 1000,
      maxSize: 10,
      // A fresh table, so no formula's `\gdef` reaches another.
      macros: {},
    });
  } catch {
    // A formula KaTeX cannot read, or nesting deep enough to run out of stack.
    return mathSource(tex, display);
  }
  budget.output -= markup.length;
  if (budget.output < 0) return mathSource(tex, display);
  const mathElement = findMath(fromHtml(markup, { fragment: true }) as Root);
  if (!mathElement) return mathSource(tex, display);
  const kind = display ? 'math-display' : 'math-inline';
  return el(display ? 'div' : 'span', { className: ['math', kind] }, [mathElement]);
}

/** A directive's attributes, as `mdast-util-directive` reads them. */
type DirectiveNode = {
  type: 'containerDirective' | 'leafDirective';
  name: string;
  attributes?: Record<string, string | null | undefined> | null;
  children: Array<{ type: string; data?: { directiveLabel?: boolean } }>;
};

/** A directive the renderer does not know: a plain quote of what it holds. */
function unknownDirective(state: State, node: DirectiveNode): Element {
  const inner = state.all(node as never);
  // A leaf directive holds only its label, which is phrasing; give it a paragraph.
  const children = node.type === 'leafDirective' ? [el('p', {}, inner)] : inner;
  return el('blockquote', {}, children);
}

/** A callout: one of the fixed tones, its label as a title, then its content. */
function callout(state: State, node: DirectiveNode): Element {
  const asked = node.attributes?.tone ?? 'note';
  const tone = (CALLOUT_TONES as readonly string[]).includes(asked) ? asked : 'note';
  const children: ElementContent[] = [];
  for (const child of node.children) {
    const rendered = state.one(child as never, node as never);
    const parts = (Array.isArray(rendered) ? rendered : [rendered]).filter(
      (part): part is ElementContent => part !== undefined
    );
    if (child.data?.directiveLabel) {
      for (const part of parts) {
        if (part.type === 'element' && part.tagName === 'p') {
          children.push(el('p', { className: [BLOCK_CLASSES.calloutTitle] }, part.children));
        }
      }
    } else {
      children.push(...parts);
    }
  }
  return el('aside', { className: ['callout', `callout-${tone}`] }, children);
}

/**
 * The tree handlers for one render: frontmatter dropped, math through KaTeX
 * under one shared budget, and directives as callouts or quotes.
 */
export function blockHandlers(): Record<string, Handler> {
  const budget: MathBudget = { source: MATH_BUDGET, output: MATH_OUTPUT_BUDGET };
  return {
    yaml: () => undefined,
    toml: () => undefined,
    math: (_state, node) => renderMath(String(node.value ?? ''), true, budget),
    inlineMath: (_state, node) => renderMath(String(node.value ?? ''), false, budget),
    containerDirective: (state, node) =>
      node.name === 'callout' ? callout(state, node) : unknownDirective(state, node),
    leafDirective: (state, node) => unknownDirective(state, node),
  };
}

/** A wiki link: `[[target#heading|label]]`, shown as its label or target. */
const WIKI_LINK = /(!?)\[\[([^[\]|\n]+?)(?:\|([^[\]\n]+?))?\]\]/g;

/**
 * Wiki links in the text of a clean tree, as their label in a span. They point
 * at other docs in the person's DorkOS, so on a page they are never links.
 *
 * @param node - The tree, after cleaning.
 */
export function showWikiLinks(node: Root | Element): void {
  node.children = node.children.flatMap((child): Array<(typeof node.children)[number]> => {
    if (child.type === 'element') {
      // Code shows what was written, wiki links included.
      if (child.tagName !== 'code' && child.tagName !== 'pre') showWikiLinks(child);
      return [child];
    }
    if (child.type !== 'text' || !child.value.includes('[[')) return [child];
    const parts: ElementContent[] = [];
    let last = 0;
    for (const match of child.value.matchAll(WIKI_LINK)) {
      const [whole, , target = '', label] = match;
      if (match.index > last)
        parts.push({ type: 'text', value: child.value.slice(last, match.index) });
      const shown = (label ?? target.split('#')[0] ?? target).trim() || target.trim();
      parts.push(
        el('span', { className: [BLOCK_CLASSES.wikiLink] }, [{ type: 'text', value: shown }])
      );
      last = match.index + whole.length;
    }
    if (parts.length === 0) return [child];
    if (last < child.value.length) parts.push({ type: 'text', value: child.value.slice(last) });
    return parts;
  }) as typeof node.children;
}
