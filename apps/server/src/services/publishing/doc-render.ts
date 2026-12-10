/**
 * A doc rendered once, at publish, into the one `index.html` its page serves
 * (spec `publish-and-share` §5.4, §6.3): the markdown's own HTML is never
 * passed through, what is left is cleaned against a short allow-list, and the
 * wrapper DorkOS writes around it says whose the page is.
 *
 * The pipeline: `mdast-util-from-markdown` with GFM, then `mdast-util-to-hast`
 * without `allowDangerousHtml` (so any HTML written in the markdown is
 * dropped), then the picture rule, then `hast-util-sanitize` with
 * {@link DOC_SCHEMA}, then `hast-util-to-html`.
 *
 * - **No script, ever.** No `<script>`, `<style>`, `<iframe>`, `<object>`,
 *   `<embed>`, `<form>` or `<svg>` survives; no event handler, no `style`
 *   attribute, and no `class` beyond the few the renderer itself writes.
 * - **Links** keep only `http:`, `https:`, `mailto:` and addresses inside the
 *   page; each carries `rel="noopener noreferrer"`.
 * - **Pictures** load only from the copy: a picture whose address is one of
 *   the copied files stays a picture; any other becomes a plain link to its
 *   address, never fetched (§5.4).
 * - **Ids** are only the footnote ids the renderer writes, each starting
 *   `user-content-`, so none can shadow a name of the page.
 *
 * The stylesheet is written inside the page: `/_dorkos/` is the content host's
 * own and refuses a page's file (the contract's `path_reserved`), and the
 * doc's policy allows an inline style (`style-src 'self' 'unsafe-inline'`).
 * The markdown can add none, since no `style` element or attribute survives.
 *
 * @module services/publishing/doc-render
 */
import path from 'node:path';
import type { Element, ElementContent, Nodes, Root, RootContent } from 'hast';
import { sanitize, type Schema } from 'hast-util-sanitize';
import { toHtml } from 'hast-util-to-html';
import { fromMarkdown, type Options as FromMarkdownOptions } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { toHast } from 'mdast-util-to-hast';
import { gfm } from 'micromark-extension-gfm';

/**
 * The fixed footer on every doc page (§6.3, PP46): whose the page is, in two
 * lines. Server text only; nothing of the markdown ever reaches it.
 */
export const DOC_FOOTER = {
  /** The first line, shown bold. */
  madeWith: 'Made with DorkOS, not by DorkOS.',
  /** The second line, before the report link. */
  whoWrote: "Someone using DorkOS made this page. DorkOS didn't write or check it.",
} as const;

/** Where "Report this page" leads, on the page's own origin (§6.5). */
export const DOC_REPORT_PATH = '/_dorkos/report';

/** The prefix every id in a doc carries, so none can clobber a name. */
const ID_PREFIX = 'user-content-';

/** Picture types a doc may copy: plain pictures, never SVG, which can carry code. */
const PICTURE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif'] as const;

/** A scheme no address can carry: `hast-util-sanitize` reads an empty list as "any". */
const NO_SCHEME = 'no scheme';

/** The most markdown a doc renders from, in bytes. */
export const DOC_MARKDOWN_MAX_BYTES = 256 * 1024;

/** The most a line may open with: indentation, `>` and list markers. */
const DOC_MAX_LINE_PREFIX = 128;

/**
 * The most inline marks one paragraph may hold: link and emphasis marks
 * (`[`, `]`, `*`, `_`, `~`, a backtick) and autolink starts (`www.`, `://`, `@`).
 */
const DOC_MAX_BLOCK_MARKS = 500;

/** The most inline marks a whole doc may hold. */
const DOC_MAX_MARKS = 20_000;

/** The most lines a doc may open as a list item; list work grows faster than the count. */
const DOC_MAX_LIST_LINES = 2_000;

/**
 * The most list items a doc may open. One line can open many nested items
 * (`- - - x`), and list work follows the items, not the lines.
 */
const DOC_MAX_LIST_ITEMS = 6_000;

/** The run of indentation, `>` and markers a list line opens with. */
const LIST_LEAD = /^[ \t>*+\-\d.)]*/;

/** One list marker in that run. */
const LIST_MARKER = /(?:[*+-]|\d{1,9}[.)])(?=[ \t]|$)/g;

/** The most lines a doc may hold. */
const DOC_MAX_LINES = 20_000;

/** What a line opens with that nests: spaces, tabs, `>`, and list markers. */
const LINE_PREFIX = /^(?:[ \t]|>|[*+-][ \t]|\d{1,9}[.)][ \t])*/;

/** A line that opens a list item, wherever it sits. */
const LIST_LINE = /^[ \t>]*(?:[*+-]|\d{1,9}[.)])(?:[ \t]|$)/;

/** One inline mark, or the start of an autolink. */
const INLINE_MARK = /[[\]*_~`]|www\.|:\/\/|@/g;

/**
 * A line that opens a code fence the scanner may skip: at column 0 only, since
 * an indented fence can sit inside a list item or quote that the next line
 * ends, and the fence with it. A backtick fence's info may hold no backtick
 * (CommonMark), or the line is not a fence and the parser reads on.
 */
const FENCE_OPEN = /^(`{3,}(?=[^`]*$)|~{3,})/;

/**
 * A line that may close a fence: up to three spaces in. A line the parser
 * would not take as a close (one with info after it) closes it here too, which
 * only counts more.
 */
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * An HTML block's opening line and what ends it (CommonMark §4.6). Inside one,
 * a fence line is HTML, not a fence, so the scanner keeps counting. A line
 * this takes as HTML that the parser does not only counts more.
 */
const HTML_BLOCKS: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [/^ {0,3}<(?:script|pre|style|textarea)(?:\s|>|$)/i, /<\/(?:script|pre|style|textarea)>/i],
  [/^ {0,3}<!--/, /-->/],
  [/^ {0,3}<\?/, /\?>/],
  [/^ {0,3}<!\[CDATA\[/, /\]\]>/],
  [/^ {0,3}<![A-Za-z]/, />/],
  // Every other HTML block ends at a blank line.
  [/^ {0,3}</, /^\s*$/],
];

/** Why a doc is refused before it is parsed. */
export type DocRenderRefusal = 'doc_too_large' | 'doc_too_complex';

/**
 * Why a doc is refused before it is parsed, or `undefined` when it may be.
 * The markdown parser does work that grows faster than the input for some
 * shapes (nesting, long lists, runs of inline marks), on the server's one
 * thread, so a small file could hold it for minutes. These bounds keep every
 * doc a person writes and refuse the shapes that only an attack takes; each
 * shape found is a timed test in `doc-render.test.ts`.
 *
 * @param markdown - The doc's source.
 */
export function docRenderRefusal(markdown: string): DocRenderRefusal | undefined {
  if (Buffer.byteLength(markdown, 'utf8') > DOC_MARKDOWN_MAX_BYTES) return 'doc_too_large';
  // CommonMark ends a line at CR, LF or CRLF; so does the scanner.
  const lines = markdown.split(/\r\n|\r|\n/);
  if (lines.length > DOC_MAX_LINES) return 'doc_too_complex';
  let fence: string | undefined;
  let htmlEnd: RegExp | undefined;
  let blockMarks = 0;
  let marks = 0;
  let listLines = 0;
  let listItems = 0;
  for (const line of lines) {
    if (fence !== undefined) {
      // Inside a code fence nothing nests; only the closing fence ends it.
      const close = FENCE_CLOSE.exec(line)?.[1];
      if (close?.[0] === fence[0] && close.length >= fence.length) fence = undefined;
      continue;
    }
    if (htmlEnd === undefined) {
      const opened = FENCE_OPEN.exec(line)?.[1];
      if (opened !== undefined) {
        fence = opened;
        continue;
      }
      htmlEnd = HTML_BLOCKS.find(([start]) => start.test(line))?.[1];
      // A block that ends on its own first line (`<!-- x -->`) is already over.
      if (
        htmlEnd &&
        htmlEnd.source !== '^\\s*$' &&
        htmlEnd.test(line.replace(/^ {0,3}<[^\s>]*/, ''))
      ) {
        htmlEnd = undefined;
      }
    } else if (htmlEnd.test(line)) {
      htmlEnd = undefined;
    }
    if ((LINE_PREFIX.exec(line)?.[0].length ?? 0) > DOC_MAX_LINE_PREFIX) return 'doc_too_complex';
    if (LIST_LINE.test(line)) {
      if (++listLines > DOC_MAX_LIST_LINES) return 'doc_too_complex';
      const lead = LIST_LEAD.exec(line)?.[0] ?? '';
      listItems += lead.match(LIST_MARKER)?.length ?? 1;
      if (listItems > DOC_MAX_LIST_ITEMS) return 'doc_too_complex';
    }
    if (line.trim() === '') blockMarks = 0;
    const lineMarks = line.match(INLINE_MARK)?.length ?? 0;
    blockMarks += lineMarks;
    marks += lineMarks;
    if (blockMarks > DOC_MAX_BLOCK_MARKS || marks > DOC_MAX_MARKS) return 'doc_too_complex';
  }
  return undefined;
}

/** Only ids the renderer itself writes. */
const OWN_ID = new RegExp(`^${ID_PREFIX}[\\w-]+$`);

/**
 * What a rendered doc may hold. Every key is set: a key left out would fall
 * back to the library's default schema, which allows more.
 */
export const DOC_SCHEMA: Schema = {
  allowComments: false,
  allowDoctypes: false,
  tagNames: [
    'a',
    'blockquote',
    'br',
    'code',
    'del',
    'em',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'hr',
    'img',
    'input',
    'li',
    'ol',
    'p',
    'pre',
    'section',
    'strong',
    'sup',
    'table',
    'tbody',
    'td',
    'th',
    'thead',
    'tr',
    'ul',
  ],
  attributes: {
    a: ['href', 'title', ['id', OWN_ID]],
    img: ['src', 'alt', 'title'],
    code: [['className', /^language-[\w-]+$/]],
    h2: [
      ['id', OWN_ID],
      ['className', 'sr-only'],
    ],
    // A task list's box: shown, never a field anyone can use.
    input: [['type', 'checkbox'], ['disabled', true], 'checked'],
    li: [
      ['id', OWN_ID],
      ['className', 'task-list-item'],
    ],
    ol: ['start', ['className', 'contains-task-list']],
    section: [['className', 'footnotes']],
    td: [['align', 'left', 'center', 'right']],
    th: [['align', 'left', 'center', 'right']],
    ul: [['className', 'contains-task-list']],
  },
  required: { input: { type: 'checkbox', disabled: true } },
  // An id is let through only when the renderer wrote it, so none is renamed here.
  clobber: [],
  clobberPrefix: ID_PREFIX,
  // An empty list would allow every scheme, so `src` names one no address can
  // have (a scheme never holds a space): a picture's address stays in the page.
  protocols: { href: ['http', 'https', 'mailto'], src: [NO_SCHEME] },
  ancestors: {
    li: ['ol', 'ul'],
    tbody: ['table'],
    td: ['table'],
    th: ['table'],
    thead: ['table'],
    tr: ['table'],
  },
  strip: ['script', 'style', 'template', 'noscript', 'textarea', 'title', 'xmp'],
};

/**
 * The page-relative path a picture's address names, when it names a picture
 * inside the doc's folder: relative, no scheme, no host, no `..`, a picture
 * type. Anything else answers `undefined`, and is never read.
 *
 * @param src - The picture's address, as written in the markdown.
 */
export function docPicturePath(src: string): string | undefined {
  // A scheme, a host (`//`), a query or a fragment: not a file of the folder.
  if (/^[a-z][a-z\d+.-]*:/i.test(src) || src.startsWith('/') || /[?#\\]/.test(src)) {
    return undefined;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(src);
  } catch {
    return undefined;
  }
  // The copy maker refuses a whole list holding `..` anywhere, so such a name is never listed.
  if (decoded.includes('\0') || decoded.includes('\\') || decoded.includes('..')) return undefined;
  // Decoded, a name may still spell a scheme, a query or a fragment: never a file to read.
  if (/[:?#]/.test(decoded)) return undefined;
  const rel = path.posix.normalize(decoded);
  if (rel.startsWith('/') || rel === '..' || rel.startsWith('../') || rel === '.') return undefined;
  if (rel.split('/').some((part) => part === '' || part === '.' || part === '..')) return undefined;
  const lower = rel.toLowerCase();
  return PICTURE_EXTENSIONS.some((ext) => lower.endsWith(ext)) ? rel : undefined;
}

/**
 * GFM: tables, task lists, strikethrough, autolinks and footnotes. Two patch
 * versions of `micromark-util-types` sit in the workspace, so the extension's
 * declared type differs from the parser's by a version only; the shape is one.
 */
const GFM = {
  extensions: [gfm()],
  mdastExtensions: [gfmFromMarkdown()],
} as unknown as FromMarkdownOptions;

/** The markdown's tree, with GFM. */
function parse(markdown: string) {
  return fromMarkdown(markdown, GFM);
}

/**
 * Every picture the markdown names inside its own folder, page-relative.
 *
 * @param markdown - The doc's source.
 */
export function docPicturePaths(markdown: string): string[] {
  type Node = { type: string; url?: string; identifier?: string; children?: Node[] };
  const urls: string[] = [];
  const referenced = new Set<string>();
  const definitions = new Map<string, string>();
  const visit = (node: Node): void => {
    if (node.type === 'image' && typeof node.url === 'string') urls.push(node.url);
    // A picture named by a reference (`![x][ref]`) is found through its definition.
    if (node.type === 'imageReference' && node.identifier) referenced.add(node.identifier);
    if (node.type === 'definition' && node.identifier && typeof node.url === 'string') {
      if (!definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
    }
    for (const child of node.children ?? []) visit(child);
  };
  visit(parse(markdown) as Node);
  for (const id of referenced) {
    const url = definitions.get(id);
    if (url !== undefined) urls.push(url);
  }
  const found = new Set<string>();
  for (const url of urls) {
    const rel = docPicturePath(url);
    if (rel !== undefined) found.add(rel);
  }
  return [...found].sort();
}

/** A page-relative path as an address: each segment percent-encoded. */
function addressOf(rel: string): string {
  return rel.split('/').map(encodeURIComponent).join('/');
}

/** Text of an element's children, for a picture turned into a link. */
function altOf(node: Element): string {
  const alt = node.properties?.alt;
  return typeof alt === 'string' && alt.trim().length > 0 ? alt : 'picture';
}

/**
 * The picture rule: a picture whose address is a copied file stays; any other
 * becomes a link to its address, with its alt text.
 */
function keepOnlyCopiedPictures(node: Root | Element, copied: ReadonlySet<string>): void {
  node.children = node.children.map((child): ElementContent | RootContent => {
    if (child.type !== 'element') return child;
    if (child.tagName === 'img') {
      const src = child.properties?.src;
      const rel = typeof src === 'string' ? docPicturePath(src) : undefined;
      if (rel !== undefined && copied.has(rel)) {
        // Written encoded, so a second pass decodes it back to the same file.
        return { ...child, properties: { ...child.properties, src: addressOf(rel) } };
      }
      return {
        type: 'element',
        tagName: 'a',
        properties: typeof src === 'string' ? { href: src } : {},
        children: [{ type: 'text', value: altOf(child) }],
      };
    }
    keepOnlyCopiedPictures(child, copied);
    return child;
  }) as typeof node.children;
}

/** Every link opens with no handle back to the page. */
function closeLinks(node: Nodes): void {
  if (node.type === 'element' && node.tagName === 'a' && node.properties?.href !== undefined) {
    node.properties.rel = ['noopener', 'noreferrer'];
  }
  if ('children' in node) for (const child of node.children) closeLinks(child);
}

/**
 * The doc's own content, cleaned: what goes inside the page's `<main>`.
 *
 * @param markdown - The doc's source.
 * @param copied - The page-relative paths of the pictures the copy holds.
 */
export function renderDocContent(markdown: string, copied: ReadonlySet<string>): Root {
  // No `allowDangerousHtml`: the markdown's own HTML is dropped here, never parsed.
  const tree = toHast(parse(markdown), { clobberPrefix: ID_PREFIX }) as Root;
  keepOnlyCopiedPictures(tree, copied);
  const clean = sanitize(tree, DOC_SCHEMA) as Root;
  // Again on the clean tree: a picture is only ever one of the copied files.
  keepOnlyCopiedPictures(clean, copied);
  closeLinks(clean);
  return clean;
}

/** The stylesheet every doc carries. Fixed; nothing of the markdown reaches it. */
export const DOC_CSS = `
:root{color-scheme:light dark;--fg:#1f2328;--muted:#59636e;--bg:#fff;--line:#d1d9e0;--code:#f6f8fa;--link:#0969da}
@media (prefers-color-scheme:dark){:root{--fg:#e6edf3;--muted:#9198a1;--bg:#0d1117;--line:#3d444d;--code:#161b22;--link:#4493f8}}
*{box-sizing:border-box}
html{background:var(--bg);color:var(--fg)}
body{margin:0;font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;overflow-wrap:break-word}
main{max-width:46rem;margin:0 auto;padding:2.5rem 1.25rem 3rem}
h1,h2,h3,h4,h5,h6{line-height:1.25;margin:1.6em 0 .6em;font-weight:600}
h1{font-size:2em;padding-bottom:.3em;border-bottom:1px solid var(--line)}
h2{font-size:1.5em;padding-bottom:.3em;border-bottom:1px solid var(--line)}
main>:first-child{margin-top:0}
p,ul,ol,blockquote,pre,table{margin:0 0 1em}
a{color:var(--link)}
img{max-width:100%;height:auto}
blockquote{margin-left:0;padding:0 1em;color:var(--muted);border-left:.25em solid var(--line)}
code{font:.875em ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:var(--code);padding:.2em .4em;border-radius:6px}
pre{background:var(--code);padding:1em;border-radius:6px;overflow:auto}
pre code{padding:0;background:none}
table{border-collapse:collapse;display:block;overflow:auto}
th,td{border:1px solid var(--line);padding:.4em .8em}
th{font-weight:600}
hr{border:0;border-top:1px solid var(--line);margin:2em 0}
.contains-task-list{list-style:none;padding-left:1.2em}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.footnotes{font-size:.875em;color:var(--muted);border-top:1px solid var(--line);margin-top:2em}
footer{max-width:46rem;margin:0 auto;padding:1rem 1.25rem 2rem;border-top:1px solid var(--line);font-size:.8125em;color:var(--muted)}
footer p{margin:0 0 .25em}
footer a{color:inherit}
`.trim();

/** One element, for the wrapper. */
function el(
  tagName: string,
  properties: Element['properties'],
  children: ElementContent[] = []
): Element {
  return { type: 'element', tagName, properties, children };
}

/** The text inside a node, as a reader sees it. */
function textOf(node: Nodes): string {
  if (node.type === 'text') return node.value;
  return 'children' in node ? node.children.map((child) => textOf(child)).join('') : '';
}

/** The doc's first top heading, as text; `undefined` when it has none. */
function headingOf(content: Root): string | undefined {
  const heading = content.children.find(
    (child): child is Element => child.type === 'element' && child.tagName === 'h1'
  );
  const text = heading ? textOf(heading).replace(/\s+/g, ' ').trim() : '';
  return text.length > 0 ? text : undefined;
}

/**
 * The whole `index.html` of a doc's page: the wrapper DorkOS writes, the
 * stylesheet, and the cleaned content. Its `<title>` is the doc's first top
 * heading, or the given fallback, written as text; it comes from the files
 * alone, so the same files always render the same page and the same digest.
 *
 * @param opts - The doc's markdown, the title when it has no heading, and the pictures the copy holds.
 */
export function renderDocPage(opts: {
  markdown: string;
  fallbackTitle: string;
  pictures: ReadonlySet<string>;
}): string {
  const content = renderDocContent(opts.markdown, opts.pictures);
  const title = headingOf(content) ?? opts.fallbackTitle;
  const page: Root = {
    type: 'root',
    children: [
      { type: 'doctype' },
      el('html', { lang: 'en' }, [
        el('head', {}, [
          el('meta', { charSet: 'utf-8' }),
          el('meta', { name: 'viewport', content: 'width=device-width, initial-scale=1' }),
          el('meta', { name: 'robots', content: 'noindex' }),
          el('meta', { name: 'referrer', content: 'no-referrer' }),
          el('title', {}, [{ type: 'text', value: title }]),
          el('style', {}, [{ type: 'text', value: DOC_CSS }]),
        ]),
        el('body', {}, [
          el('main', {}, content.children as ElementContent[]),
          el('footer', {}, [
            el('p', {}, [el('strong', {}, [{ type: 'text', value: DOC_FOOTER.madeWith }])]),
            el('p', {}, [
              { type: 'text', value: `${DOC_FOOTER.whoWrote} ` },
              el('a', { href: DOC_REPORT_PATH, rel: ['noopener', 'noreferrer'] }, [
                { type: 'text', value: 'Report this page' },
              ]),
            ]),
          ]),
        ]),
      ]),
    ],
  };
  return `${toHtml(page)}\n`;
}
