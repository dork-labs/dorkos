/**
 * A doc rendered once at publish (spec `publish-and-share` §5.4, PP24, PP39):
 * every hostile thing a markdown file can hold renders inert. Each payload is
 * checked two ways: the payload's own marker is gone or harmless, and the
 * whole page holds only the tags, attributes and URL schemes the allow-list
 * names. The schema is also run straight on a hostile tree, so it holds even
 * if the markdown step ever let something through.
 */
import type { Element, Root } from 'hast';
import { sanitize } from 'hast-util-sanitize';
import { toHtml } from 'hast-util-to-html';
import { describe, expect, it } from 'vitest';

import {
  DOC_REPORT_PATH,
  DOC_SCHEMA,
  DOC_MARKDOWN_MAX_BYTES,
  DOC_FOOTER,
  docPicturePath,
  docRenderRefusal,
  docPicturePaths,
  renderDocPage,
} from '../doc-render.js';

/** Tags the wrapper writes, and those the content may hold. */
const WRAPPER_TAGS = ['html', 'head', 'meta', 'title', 'style', 'body', 'main', 'footer'];
const ALLOWED_TAGS = new Set([...(DOC_SCHEMA.tagNames ?? []), ...WRAPPER_TAGS]);

/** Attributes anything on the page may carry. */
const ALLOWED_ATTRIBUTES = new Set([
  'align',
  'alt',
  'charset',
  'checked',
  'class',
  'content',
  'disabled',
  'href',
  'id',
  'lang',
  'name',
  'rel',
  'src',
  'start',
  'title',
  'type',
]);

/** Render a doc's body with no pictures copied, unless named. */
function render(markdown: string, pictures: string[] = []): string {
  return renderDocPage({ markdown, fallbackTitle: 'Plan', pictures: new Set(pictures) });
}

/** The page with its fixed stylesheet cut out, so only what the doc made is read. */
function bodyOf(html: string): string {
  return html.replace(/<style>[\s\S]*?<\/style>/, '<style></style>');
}

/**
 * The page holds only allowed tags and attributes (so no event handler and no
 * `style`), and every address is `http:`, `https:`, `mailto:` or inside the
 * page. Text inside an attribute's quotes is escaped, so it is read as a value.
 */
function expectInert(html: string): void {
  const body = bodyOf(html);
  for (const [, tag] of body.matchAll(/<\/?([a-zA-Z][\w:-]*)/g)) {
    expect(ALLOWED_TAGS, `tag <${tag}>`).toContain(tag!.toLowerCase());
  }
  for (const [, tagBody] of body.matchAll(/<[a-zA-Z][\w:-]*((?:\s[^>]*)?)>/g)) {
    for (const [, attribute] of tagBody!.matchAll(
      /\s([^\s=>"']+)(?:=(?:"[^"]*"|'[^']*'|[^\s>]*))?/g
    )) {
      expect(ALLOWED_ATTRIBUTES, `attribute ${attribute}`).toContain(attribute!.toLowerCase());
    }
  }
  for (const [, , value] of body.matchAll(/\s(href|src)="([^"]*)"/g)) {
    const scheme = /^([a-z][a-z\d+.-]*):/i.exec(value!)?.[1]?.toLowerCase();
    expect([undefined, 'http', 'https', 'mailto'], `address ${value}`).toContain(scheme);
  }
}

describe('hostile markdown renders inert (PP24)', () => {
  it.each([
    ['a raw script tag', '<script>alert("pwn-script")</script>', 'pwn-script'],
    ['a script tag inline', 'Hi <script>alert(1)</script> there', '<script'],
    ['a picture with an error handler', '<img src=x onerror="alert(1)">', 'onerror'],
    ['an inline event handler', '<p onclick="alert(1)">click</p>', 'onclick'],
    ['a style attribute', '<p style="position:fixed;inset:0">cover</p>', 'position:fixed'],
    ['a style element', '<style>body{display:none}</style>', 'display:none'],
    ['an iframe', '<iframe src="https://evil.example"></iframe>', '<iframe'],
    ['an object', '<object data="x.swf"></object>', '<object'],
    ['an embed', '<embed src="x.swf">', '<embed'],
    ['a form', '<form action="https://evil.example"><input name=p></form>', '<form'],
    ['an SVG with a load handler', '<svg onload="alert(1)"><circle r=1 /></svg>', '<svg'],
    ['SVG inside a picture', '<img src="data:image/svg+xml,<svg onload=alert(1)>">', 'data:'],
    [
      'a meta refresh',
      '<meta http-equiv="refresh" content="0;url=https://evil.example">',
      'refresh',
    ],
    ['a base element', '<base href="https://evil.example/">', '<base'],
    ['a link element', '<link rel="stylesheet" href="https://evil.example/x.css">', 'evil'],
    ['a javascript link', '[click](javascript:alert(1))', 'javascript:'],
    ['a javascript link, mixed case', '[click](JaVaScRiPt:alert(1))', 'javascript:'],
    ['a javascript link, entity-encoded', '[click](&#106;avascript:alert(1))', 'javascript:'],
    ['a javascript link, tab inside', '[click](java\tscript:alert(1))', 'href="java'],
    [
      'a javascript link, percent-encoded colon',
      '[click](javascript%3Aalert(1))',
      'href="javascript:',
    ],
    ['a vbscript link', '[click](vbscript:msgbox(1))', 'vbscript:'],
    ['a data link', '[click](data:text/html;base64,PHNjcmlwdD4=)', 'data:'],
    ['a javascript autolink', '<javascript:alert(1)>', 'href="javascript'],
    ['a javascript link definition', '[click][x]\n\n[x]: javascript:alert(1)', 'javascript:'],
    ['a javascript picture', '![x](javascript:alert(1))', 'javascript:'],
    ['a data picture', '![x](data:image/png;base64,iVBORw0KGgo=)', 'data:'],
    ['a vbscript picture', '![x](vbscript:alert(1))', 'vbscript:'],
    [
      'a link title that breaks out',
      '[a](https://ok.example "x\\" onmouseover=\\"alert(1)")',
      'onmouseover="',
    ],
    ['a protocol-relative picture', '![x](//evil.example/a.png)', 'src="//'],
    ['HTML entities for a tag', '&lt;script&gt;alert(1)&lt;/script&gt;', '<script'],
    ['a comment', '<!-- <script>alert(1)</script> -->', '<!--'],
    ['nested: a script split by a tag', '<scr<script>ipt>alert(1)</scr</script>ipt>', '<script'],
    ['nested: a script in a code span', '`<script>alert(1)</script>`', '<script'],
    [
      'nested: HTML inside a table cell',
      '| a |\n|---|\n| <img src=x onerror=alert(1)> |',
      'onerror',
    ],
    ['nested: HTML inside a list', '- <a href="javascript:alert(1)">x</a>', 'javascript:'],
    [
      'nested: HTML inside a quote',
      '> <iframe srcdoc="<script>alert(1)</script>"></iframe>',
      'srcdoc',
    ],
    ['nested: a link inside a picture alt', '![[x](javascript:alert(1))](a.png)', 'javascript:'],
    ['a template', '<template><script>alert(1)</script></template>', '<template'],
    [
      'a noscript breakout',
      '<noscript><p title="</noscript><img src=x onerror=alert(1)>">',
      'onerror',
    ],
    [
      'a math element',
      '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>',
      'onerror',
    ],
  ])('%s', (_what, markdown, marker) => {
    const html = render(markdown);
    expectInert(html);
    expect(bodyOf(html).toLowerCase()).not.toContain(marker.toLowerCase());
  });

  it('keeps a copied picture`s alt text inside its quotes', () => {
    const html = render('![x" onerror="alert(1)](a.png)', ['a.png']);
    expectInert(html);
    expect(html).toContain('<img src="a.png" alt="x&#x22; onerror=&#x22;alert(1)">');
  });

  it('keeps the text of dropped HTML out of any tag, as plain text at most', () => {
    const html = render('# Title\n\n<b>bold?</b> and <script>x</script> text');
    expectInert(html);
    expect(html).not.toContain('<b>');
  });

  it('writes a title from the doc as text, never markup', () => {
    const html = render('# &lt;/title&gt;&lt;script&gt;alert(1)');
    expectInert(html);
    expect(html).toContain('<title>&#x3C;/title>&#x3C;script>alert(1)</title>');
    expect(html).not.toContain('<script');
  });
});

describe('the allow-list on its own, on a tree the markdown step could never make', () => {
  const hostile = (tagName: string, properties: Element['properties'], text = 'x'): Root => ({
    type: 'root',
    children: [{ type: 'element', tagName, properties, children: [{ type: 'text', value: text }] }],
  });

  it.each<[string, Element['properties']]>([
    ['script', {}],
    ['iframe', { src: 'https://evil.example' }],
    ['object', { data: 'x' }],
    ['embed', { src: 'x' }],
    ['form', { action: 'https://evil.example' }],
    ['svg', { onLoad: 'alert(1)' }],
    ['style', {}],
    ['link', { href: 'https://evil.example' }],
    ['meta', { httpEquiv: ['refresh'] }],
    ['base', { href: 'https://evil.example' }],
  ])('drops <%s>', (tagName, properties) => {
    const html = toHtml(sanitize(hostile(tagName, { ...properties }), DOC_SCHEMA));
    expect(html).not.toContain(`<${tagName}`);
  });

  it.each<[string, Element['properties'], string]>([
    ['an event handler', { onClick: 'alert(1)' }, 'onclick'],
    ['a style', { style: 'color:red' }, 'style'],
    ['a class it did not write', { className: ['dorkos-footer'] }, 'class'],
    ['an id it did not write', { id: 'footer' }, 'id'],
    ['a name, which could clobber a global', { name: 'location' }, 'name'],
    ['an id spelled like its own, with more after', { id: 'user-content-x" onclick="y' }, 'id'],
    ['a javascript address', { href: 'javascript:alert(1)' }, 'href'],
    ['a vbscript address', { href: 'vbscript:alert(1)' }, 'href'],
    ['a data address', { href: 'data:text/html,x' }, 'href'],
    ['a target', { target: '_top' }, 'target'],
  ])('strips %s from a link', (_what, properties, attribute) => {
    const html = toHtml(sanitize(hostile('a', { ...properties }), DOC_SCHEMA));
    expect(html).toBe('<a>x</a>');
    expect(html).not.toContain(attribute);
  });

  it.each(['https://evil.example/a.png', 'data:image/png;base64,AAAA', 'javascript:alert(1)'])(
    'keeps no outside address on a picture: %s',
    (src) => {
      const html = toHtml(sanitize(hostile('img', { src }), DOC_SCHEMA));
      expect(html).not.toContain('src');
    }
  );

  it('keeps a task box shown and never usable', () => {
    const html = toHtml(
      sanitize(hostile('input', { type: 'text', name: 'p', disabled: false }), DOC_SCHEMA)
    );
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('disabled');
    expect(html).not.toContain('name=');
  });
});

describe('what a doc keeps (PP39, §5.4)', () => {
  it('renders the ordinary things a doc holds', () => {
    const html = render(
      [
        '# The Q3 plan',
        '',
        'Some **bold**, _em_, ~~gone~~ and `code`.',
        '',
        '- [x] done',
        '- [ ] to do',
        '',
        '| a | b |',
        '|:--|--:|',
        '| 1 | 2 |',
        '',
        '```ts',
        'const a = 1;',
        '```',
        '',
        'A note[^1].',
        '',
        '[^1]: The note.',
      ].join('\n')
    );
    expectInert(html);
    for (const part of [
      '<h1>The Q3 plan</h1>',
      '<strong>bold</strong>',
      '<em>em</em>',
      '<del>gone</del>',
      '<code>code</code>',
      '<input type="checkbox" checked disabled>',
      '<th align="left">a</th>',
      '<code class="language-ts">',
      'id="user-content-fn-1"',
      'href="#user-content-fn-1"',
    ]) {
      expect(html).toContain(part);
    }
  });

  it('opens a link to another site with no handle back to the page', () => {
    const html = render(
      '[the site](https://example.com/x) and <https://example.org> and www.example.net'
    );
    expect(html).toContain(
      '<a href="https://example.com/x" rel="noopener noreferrer">the site</a>'
    );
    expect(html).toContain('href="https://example.org" rel="noopener noreferrer"');
    expect(html).toContain('href="http://www.example.net" rel="noopener noreferrer"');
    expect(html).not.toContain('target=');
  });

  it('keeps a mailto link', () => {
    expect(render('[mail](mailto:maya@example.com)')).toContain('href="mailto:maya@example.com"');
  });

  it('shows a copied picture, and any other as its link, never loaded', () => {
    const html = render(
      '![chart](pics/chart.png) ![remote](https://cdn.example/a.png) ![missing](pics/gone.png)',
      ['pics/chart.png']
    );
    expect(html).toContain('<img src="pics/chart.png" alt="chart">');
    expect(html).toContain(
      '<a href="https://cdn.example/a.png" rel="noopener noreferrer">remote</a>'
    );
    expect(html).toContain('<a href="pics/gone.png" rel="noopener noreferrer">missing</a>');
    expect(html.match(/<img /g)).toHaveLength(1);
  });

  it('writes the fixed line, the report link and noindex, and no script at all', () => {
    const html = render('# Hello');
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain(
      `<footer><p><strong>${DOC_FOOTER.madeWith}</strong></p><p>${DOC_FOOTER.whoWrote} <a href="${DOC_REPORT_PATH}"`
    );
    expect(DOC_FOOTER.madeWith).toBe('Made with DorkOS, not by DorkOS.');
    expect(DOC_FOOTER.whoWrote).toBe(
      "Someone using DorkOS made this page. DorkOS didn't write or check it."
    );
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).toContain('<title>Hello</title>');
    expect(html).not.toMatch(/<script/i);
  });

  it('takes its title from the file name when the doc has no top heading', () => {
    expect(render('Just text.')).toContain('<title>Plan</title>');
  });

  it('renders the same files to the same bytes', () => {
    const markdown = '# Same\n\n![p](p.png)';
    expect(render(markdown, ['p.png'])).toBe(render(markdown, ['p.png']));
  });
});

describe('the pictures a doc names (§5.4)', () => {
  it.each([
    ['pics/a.png', 'pics/a.png'],
    ['./pics/a.png', 'pics/a.png'],
    ['pics/my%20chart.jpg', 'pics/my chart.jpg'],
    ['A.WEBP', 'A.WEBP'],
  ])('reads %s as %s', (src, rel) => {
    expect(docPicturePath(src)).toBe(rel);
  });

  it.each([
    'https://cdn.example/a.png',
    '//cdn.example/a.png',
    '/abs/a.png',
    '../a.png',
    'pics/../../a.png',
    '%2e%2e/a.png',
    'a.png?x=1',
    'a.png#x',
    'pics\\a.png',
    'data:image/png;base64,AAAA',
    'javascript:alert(1)//a.png',
    'diagram.svg',
    'notes.md',
    '%E0%A4%A.png',
    'a%00.png',
    'C%3a/x.png',
    'x%3Aimg.png',
    'a%3Fb.png',
    'a%23b.png',
  ])('never reads %s', (src) => {
    expect(docPicturePath(src)).toBeUndefined();
  });

  it('lists each picture inside the folder once, by reference too', () => {
    const markdown = [
      '![a](pics/a.png) ![again](./pics/a.png) ![out](https://x.example/b.png)',
      '![ref][r] [link only][l]',
      '',
      '[r]: pics/c.gif',
      '[l]: pics/linked.png',
      '',
      '<img src="raw.png">',
    ].join('\n');
    expect(docPicturePaths(markdown)).toEqual(['pics/a.png', 'pics/c.gif']);
  });
});

describe('a doc the parser would be held up by (DoS)', () => {
  const nestedList = (depth: number) =>
    Array.from({ length: depth }, (_, i) => `${'  '.repeat(i)}- x`).join('\n');

  it.each([
    ['nested links', '['.repeat(10_000) + 'a' + '](x)'.repeat(10_000)],
    ['nested quotes', '>'.repeat(100_000) + ' x'],
    ['nested emphasis', '*a '.repeat(10_000) + 'b' + ' a*'.repeat(10_000)],
    ['nested lists', nestedList(500)],
    ['lists nested inline', Array.from({ length: 200 }, (_, i) => '- '.repeat(i) + 'x').join('\n')],
    // Security's read of #5500: shapes under the first bounds that took 9 to 44 s a parse.
    ['nested list markers on many lines', '- - - x\n'.repeat(31_000)],
    ['a long flat list', '- x\n'.repeat(40_000)],
    ['a run of strikethrough marks', 'a~b '.repeat(60_000)],
    ['a run of code-span marks', '` a '.repeat(64_000)],
    ['a run of autolinks', 'www.a '.repeat(42_000)],
    ['a fence that is not one, hiding the rest', '``` a`b\n' + '- - - x\n'.repeat(31_000)],
    // Security's second read: shapes that steered the scanner itself.
    ['list lines ended by CR alone', '- - - x\r'.repeat(31_000)],
    [
      'a fence opened inside a list item, hiding the rest',
      '- a\n  ```\n' + '- - - x\n'.repeat(19_990),
    ],
    ['a fence at three spaces inside an item', '- a\n   ```\n' + '- - - x\n'.repeat(19_990)],
    ['strikethrough behind an item fence', '- a\n  ```\n' + 'a~b '.repeat(60_000)],
    [
      'a fence inside an HTML comment, hiding the rest',
      '<!--\n\n```\n-->\n' + '- - - x\n'.repeat(19_990),
    ],
    [
      'a fence inside an HTML block, hiding the rest',
      '<div>\n```\n\n' + '- - - x\n'.repeat(19_990),
    ],
    // Security's third read: one line opening many nested items.
    ['many items nested on each list line', ('- '.repeat(60) + 'x\n').repeat(2_000)],
    ['many marked paragraphs', Array.from({ length: 150 }, () => '*a '.repeat(150)).join('\n\n')],
  ])('refuses %s before parsing', (_what, markdown) => {
    expect(docRenderRefusal(markdown)).toBe('doc_too_complex');
  });

  it('still skips a real code fence at column 0, and its HTML-looking lines', () => {
    const code = [
      '```html',
      ...Array.from({ length: 3_000 }, () => '<a href="x">[a_b]* ~c~ `d`</a>'),
      '```',
    ];
    const markdown = ['# Code', '', '<!-- a note -->', '', ...code, '', 'After.'].join('\n');
    expect(docRenderRefusal(markdown)).toBeUndefined();
  });

  it('refuses a doc over its size', () => {
    expect(docRenderRefusal('a'.repeat(DOC_MARKDOWN_MAX_BYTES + 1))).toBe('doc_too_large');
  });

  it('keeps what people write: deep-ish lists, quotes, and marks inside code fences', () => {
    const code = [
      '```py',
      ...Array.from({ length: 300 }, () => 'snake_case_name = a_b * c_d[e]'),
      '```',
    ];
    const markdown = [
      nestedList(20),
      '',
      '> > > quoted',
      '',
      ...code,
      '',
      'Some *em* and [a](b).',
    ].join('\n');
    expect(docRenderRefusal(markdown)).toBeUndefined();
    expect(render(markdown)).toContain('snake_case_name');
  });

  it('a picture whose name needs encoding keeps one file and a valid address', () => {
    const html = render('![chart](my%20chart.png)', ['my chart.png']);
    expect(html).toContain('<img src="my%20chart.png" alt="chart">');
  });
});

describe('the slowest doc the bounds still allow (DoS ceiling)', () => {
  const paragraphs = (unit: string, times: number, count: number) =>
    Array.from({ length: count }, () => unit.repeat(times)).join('\n\n');

  // Each is the largest of its shape that passes; about 0.1 to 0.9 s a parse on a laptop.
  // The ceiling is loose for a slow CI runner, and far under the 9 to 44 s these shapes took.
  it.each([
    ['nested list markers', '- - - x\n'.repeat(2_000)],
    ['deep list lines up to the item cap', ('- '.repeat(60) + 'x\n').repeat(100)],
    ['a flat list', '- x\n'.repeat(2_000)],
    ['strikethrough marks', paragraphs('a~b ', 499, 40)],
    ['code-span marks', paragraphs('` a ', 499, 40)],
    ['autolinks', paragraphs('www.a ', 499, 40)],
    ['table rows', '| a | b |\n|---|---|\n' + '| x | y |\n'.repeat(19_000)],
    ['deep quotes', ('>'.repeat(127) + ' x\n').repeat(2_000)],
  ])('renders %s at its bound within the ceiling', (_what, markdown) => {
    expect(docRenderRefusal(markdown)).toBeUndefined();
    const started = performance.now();
    render(markdown);
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
