/**
 * The doc blocks a published doc reads beyond GFM (spec `publish-and-share`
 * §5.4): math through KaTeX to MathML only, callouts from a fixed list,
 * frontmatter dropped, wiki links as text. Each is shown to render, and each
 * hostile form to render inert: no link, class, id or style the doc wrote,
 * and no MathML outside the renderer's own `<math>`. The parse-cost shapes
 * these blocks add are timed refusals and at-bound passes.
 */
import type { Element, Root } from 'hast';
import { sanitize } from 'hast-util-sanitize';
import { toHtml } from 'hast-util-to-html';
import { describe, expect, it } from 'vitest';

import { CALLOUT_TONES, MATH_BUDGET, MATH_FORMULA_MAX } from '../doc-blocks.js';
import {
  DOC_CSS,
  DOC_CSS_MAX_BYTES,
  DOC_SCHEMA,
  docRenderRefusal,
  renderDocContent,
} from '../doc-render.js';

/** The doc's content as HTML, with no pictures copied. */
function html(markdown: string): string {
  return toHtml(renderDocContent(markdown, new Set()));
}

/** Every attribute name in some HTML. */
function attributeNames(markup: string): string[] {
  const names: string[] = [];
  for (const [, body] of markup.matchAll(/<[a-zA-Z][\w:-]*((?:\s[^>]*)?)>/g)) {
    for (const [, name] of body!.matchAll(/\s([^\s=>"']+)(?:=(?:"[^"]*"|'[^']*'|[^\s>]*))?/g)) {
      names.push(name!.toLowerCase());
    }
  }
  return names;
}

describe('math (KaTeX, MathML only)', () => {
  it('renders inline and display math as MathML in the renderer`s own wrapper', () => {
    const out = html('Energy $E=mc^2$.\n\n$$\n\\frac{a}{b}\n$$');
    expect(out).toContain(
      '<span class="math math-inline"><math xmlns="http://www.w3.org/1998/Math/MathML">'
    );
    expect(out).toContain('<mi>E</mi><mo>=</mo>');
    expect(out).toContain(
      '<div class="math math-display"><math xmlns="http://www.w3.org/1998/Math/MathML" display="block">'
    );
    expect(out).toContain('<mfrac><mi>a</mi><mi>b</mi></mfrac>');
    // No KaTeX HTML output, so no KaTeX classes, styles or fonts are needed.
    expect(out).not.toMatch(/class="katex/);
    expect(out).not.toContain('style=');
  });

  it.each([
    ['a javascript link', '\\href{javascript:alert(1)}{x}', 'javascript'],
    ['an outside link', '\\href{https://evil.example}{x}', 'evil.example'],
    ['a url', '\\url{https://evil.example}', 'href'],
    ['a picture', '\\includegraphics{https://evil.example/a.png}', 'evil.example/a.png"'],
    ['a class', '\\htmlClass{evil}{x}', 'class="evil'],
    ['an id', '\\htmlId{evil}{x}', 'id="evil'],
    ['a style', '\\htmlStyle{position:fixed}{x}', 'position:fixed;'],
    ['a data attribute', '\\htmlData{foo=bar}{x}', 'data-foo'],
    ['a colour', '\\color{red}{x}', 'mathcolor'],
    ['a background', '\\colorbox{red}{x}', 'mathbackground'],
    ['a huge rule', '\\rule{1000em}{1000em}', '1000em'],
  ])('keeps %s inert', (_what, tex, marker) => {
    // The formula's source stays only as the annotation's text; the markup is what must be inert.
    const out = html(`$${tex}$`).replace(/<annotation[^>]*>[^<]*<\/annotation>/g, '');
    expect(out).not.toContain(marker);
    expect(out).not.toContain('<a ');
    for (const name of attributeNames(out)) {
      expect([
        'class',
        'xmlns',
        'display',
        'encoding',
        'mathvariant',
        'width',
        'height',
        'depth',
        'fence',
        'stretchy',
        'lspace',
        'rspace',
        'minsize',
        'maxsize',
        'scriptlevel',
        'displaystyle',
        'accent',
        'accentunder',
        'voffset',
      ]).toContain(name);
    }
  });

  it.each([
    ['\\def', '\\def\\a{xx}\\a\\a'],
    ['\\gdef', '\\gdef\\a{xx}\\a'],
    ['\\edef', '\\edef\\a{xx}\\a'],
    ['\\newcommand', '\\newcommand{\\a}{xx}\\a'],
    ['\\renewcommand', '\\renewcommand{\\a}{xx}\\a'],
    ['\\let', '\\let\\a=x\\a'],
    ['\\global', '\\global\\def\\a{xx}\\a'],
  ])('shows a formula defining its own macro (%s) as source, never rendered', (_what, tex) => {
    const out = html(`$${tex}$`);
    expect(out).not.toContain('<math');
    expect(out).toContain('<code class="language-math">');
  });

  it('shows a formula KaTeX cannot read as its source', () => {
    expect(html('$\\frac{a$')).toContain('<code class="language-math">\\frac{a</code>');
  });

  it('shows a formula over its length, and formulas past the doc`s budget, as source', () => {
    expect(html(`$${'x+'.repeat(MATH_FORMULA_MAX)}y$`)).not.toContain('<math');
    const formula = `$${'x+'.repeat(MATH_FORMULA_MAX / 2 - 1)}y$`;
    const count = Math.ceil(MATH_BUDGET / (MATH_FORMULA_MAX - 1)) + 2;
    const out = html(Array.from({ length: count }, () => formula).join('\n\n'));
    const rendered = out.match(/<math /g)?.length ?? 0;
    expect(rendered).toBeGreaterThan(0);
    expect(rendered).toBeLessThan(count);
  });

  it('keeps each formula`s macros its own', () => {
    // A macro a formula could define is refused anyway; KaTeX's own table is fresh each time.
    const out = html('$a$ and $\\R$');
    expect(out.match(/<math /g)).toHaveLength(2);
  });
});

describe('the MathML allow-list on its own, on a tree KaTeX never writes', () => {
  const tree = (children: Element['children']): Root => ({
    type: 'root',
    children: [
      {
        type: 'element',
        tagName: 'span',
        properties: { className: ['math', 'math-inline'] },
        children: [{ type: 'element', tagName: 'math', properties: {}, children }],
      },
    ],
  });
  const node = (tagName: string, properties: Element['properties'], text = 'x'): Element => ({
    type: 'element',
    tagName,
    properties,
    children: [{ type: 'text', value: text }],
  });

  it.each([
    ['a link on any element', node('mi', { href: 'javascript:alert(1)' }), 'href'],
    ['a style', node('mtext', { style: 'position:fixed' }), 'style'],
    ['a class', node('mi', { className: ['evil'] }), 'evil'],
    ['an id', node('mi', { id: 'evil' }), 'id'],
    ['a colour', node('mi', { mathcolor: 'red' }), 'mathcolor'],
    ['a handler', node('mrow', { onclick: 'alert(1)' }), 'onclick'],
    [
      'annotation-xml, which may hold HTML',
      node('annotation-xml', { encoding: 'text/html' }),
      '<annotation-xml',
    ],
    ['maction', node('maction', { actiontype: 'toggle' }), '<maction'],
    ['mglyph', node('mglyph', { src: 'https://evil.example/a.png' }), '<mglyph'],
    ['a mathvariant it does not know', node('mi', { mathvariant: 'evil' }), 'mathvariant'],
    ['a length that is not one', node('mspace', { width: 'expression(alert(1))' }), 'width'],
  ])('drops %s', (_what, child, marker) => {
    const out = toHtml(sanitize(tree([child]), DOC_SCHEMA));
    expect(out).not.toContain(marker);
  });

  it('drops MathML that is not inside the renderer`s own math', () => {
    const loose: Root = { type: 'root', children: [node('mi', {}), node('math', {})] };
    expect(toHtml(sanitize(loose, DOC_SCHEMA))).toBe('xx');
  });
});

describe('callouts and other directives', () => {
  it.each(CALLOUT_TONES)('renders a %s callout with its title and content', (tone) => {
    const out = html(`:::callout[Heads up]{tone="${tone}"}\nBe **careful**.\n:::`);
    expect(out).toBe(
      `<aside class="callout callout-${tone}"><p class="callout-title">Heads up</p><p>Be <strong>careful</strong>.</p></aside>`
    );
  });

  it('makes an unknown tone a note, and never takes a class, id or style from the doc', () => {
    const out = html(':::callout{tone="evil" class="x" #y style="color:red" onclick="z"}\nHi\n:::');
    expect(out).toBe('<aside class="callout callout-note"><p>Hi</p></aside>');
  });

  it.each([
    [
      'an unknown container',
      ':::script{src="x"}\nInside\n:::',
      '<blockquote><p>Inside</p></blockquote>',
    ],
    [
      'an unknown leaf',
      '::embed[label]{src="https://evil.example"}',
      '<blockquote><p>label</p></blockquote>',
    ],
    [
      'an iframe directive',
      '::iframe{src="https://evil.example"}',
      '<blockquote><p></p></blockquote>',
    ],
  ])('renders %s as a plain quote', (_what, markdown, expected) => {
    expect(html(markdown)).toBe(expected);
  });

  it('leaves text that only looks like an inline directive as text', () => {
    expect(html('Say :smile: and note:this and :name[x]{a=b}.')).toBe(
      '<p>Say :smile: and note:this and :name[x]{a=b}.</p>'
    );
  });
});

describe('frontmatter, wiki links and Mermaid', () => {
  it.each([
    ['YAML', '---\ntitle: secret\n---\n# Doc'],
    ['TOML', '+++\ntitle = "secret"\n+++\n# Doc'],
  ])('drops %s frontmatter', (_what, markdown) => {
    const out = html(markdown);
    expect(out).toBe('<h1>Doc</h1>');
    expect(out).not.toContain('secret');
  });

  it('shows wiki links as their label in a span, never a link', () => {
    const out = html('See [[Other page|the other]], [[Plain#Heading]] and ![[Embed]].');
    expect(out).toBe(
      '<p>See <span class="wiki-link">the other</span>, <span class="wiki-link">Plain</span> and <span class="wiki-link">Embed</span>.</p>'
    );
    expect(out).not.toContain('<a');
  });

  it('keeps wiki links in code as written', () => {
    expect(html('`[[Page]]`')).toBe('<p><code>[[Page]]</code></p>');
  });

  it('keeps a Mermaid diagram as a code block', () => {
    expect(html('```mermaid\ngraph TD; A-->B\n```')).toBe(
      '<pre><code class="language-mermaid">graph TD; A-->B\n</code></pre>'
    );
  });
});

describe('the parse cost these blocks add (DoS)', () => {
  const paragraphs = (unit: string, times: number, count: number) =>
    Array.from({ length: count }, () => unit.repeat(times)).join('\n\n');
  const nested = (depth: number) =>
    Array.from({ length: depth }, (_, i) => ':'.repeat(3 + depth - i) + 'x').join('\n');

  it.each([
    ['too many directives', Array.from({ length: 101 }, () => ':::callout\nx\n:::').join('\n\n')],
    ['deep directives around many lines', `${nested(99)}\n${'y\n'.repeat(19_800)}`],
    ['directives of one length, nested', `${':::a\n'.repeat(99)}${'y\n'.repeat(19_800)}`],
    ['a deep quote continued lazily', `${'>'.repeat(127)} x\n${'y\n'.repeat(19_998)}`],
    ['a deep list continued lazily', `${'> '.repeat(60)}- x\n${'y\n'.repeat(19_998)}`],
    ['a run of math marks', paragraphs('$a$ ', 300, 1)],
  ])('refuses %s before parsing', (_what, markdown) => {
    expect(docRenderRefusal(markdown)).toBe('doc_too_complex');
  });

  // The largest of each shape that passes; about 0.1 to 0.6 s a parse on a laptop.
  it.each([
    ['inline math', paragraphs('$a$ ', 249, 40)],
    ['display math', Array.from({ length: 5_000 }, () => '$$\nx^2\n$$').join('\n\n')],
    [
      'big matrices',
      Array.from(
        { length: 80 },
        () =>
          `$$\n\\begin{matrix}${Array.from({ length: 40 }, () => Array(40).fill('a').join('&')).join('\\\\')}\\end{matrix}\n$$`
      ).join('\n\n'),
    ],
    ['deep fractions', `$$\n${'\\frac{'.repeat(20_000)}x${'}{y}'.repeat(20_000)}\n$$`],
    ['nested directives around lines', `${nested(99)}\n${'y\n'.repeat(2_800)}`],
    ['a deep quote continued lazily', `${'>'.repeat(127)} x\n${'y\n'.repeat(2_300)}`],
    [
      'many callouts',
      Array.from({ length: 100 }, () => ':::callout{tone="warn"}\nx\n:::').join('\n\n'),
    ],
  ])('renders %s at its bound within the ceiling', (_what, markdown) => {
    expect(docRenderRefusal(markdown)).toBeUndefined();
    const started = performance.now();
    html(markdown);
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});

describe('the doc stylesheet', () => {
  it('stays under its size, fetches nothing and names no outside font', () => {
    expect(Buffer.byteLength(DOC_CSS, 'utf8')).toBeLessThanOrEqual(DOC_CSS_MAX_BYTES);
    expect(DOC_CSS).not.toMatch(/url\(|@import|@font-face|https?:/);
  });

  it('clips the doc to its own box, so nothing it writes paints over the footer', () => {
    // MathML offsets move paint, not layout: three nested raiseboxes reach -30em.
    expect(html('$\\raisebox{-10em}{\\raisebox{-10em}{\\raisebox{-10em}{X}}}$')).toContain(
      'voffset'
    );
    expect(DOC_CSS).toMatch(/(^|\n)main\{[^}]*overflow:clip/);
  });

  it('puts every table in its own scrolling box, so the clip never cuts one off', () => {
    expect(html('| a |\n|---|\n| b |')).toMatch(/^<div class="table-scroll"><table>/);
  });
});
