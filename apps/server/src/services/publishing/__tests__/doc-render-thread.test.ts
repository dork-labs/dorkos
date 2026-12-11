/**
 * A doc is parsed off the server's thread, with a hard time limit (DOR-5686):
 * a shape the pre-parse bounds miss is stopped at the budget and refused, the
 * server's thread keeps running meanwhile, every stopped thread ends, a page
 * renders on the thread exactly as it does in-process, and a build without the
 * thread refuses the doc rather than parsing it here.
 */
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { docPicturePaths, docRenderRefusal, renderDocPage } from '../doc-render.js';
import {
  DOC_RENDER_BUDGET_MS,
  createDocRenderThread,
  liveDocRenderThreads,
} from '../doc-render-thread.js';
import { testDocThread } from './doc-thread-fixture.js';

const thread = testDocThread();

/**
 * A deep quote continued lazily for many lines: Security's shape from before
 * #5504's nesting-work bound, which held the parser for seconds at 20,000 lines.
 * Twice as long here, so it runs well past the budget on any machine.
 */
const LAZY_QUOTE = `${'>'.repeat(127)} x\n${'y\n'.repeat(40_000)}`;

/** Docs a person writes, each a feature of the renderer. */
const FIXTURES: Record<string, string> = {
  'headings and text':
    '# Plan\n\nSome *emphasis*, **strong**, `code` and ~~gone~~.\n\n## Next\n\nMore.',
  'a table': '| a | b |\n|:--|--:|\n| 1 | 2 |\n| 3 | 4 |',
  'a task list': '- [x] done\n- [ ] open\n  - nested',
  footnotes: 'A claim.[^1]\n\n[^1]: The source.',
  links: '[site](https://example.com) and <https://example.org> and www.example.net',
  pictures: '![kept](pics/a.png) ![gone](https://example.com/b.png) ![ref][r]\n\n[r]: pics/c.gif',
  'raw HTML': '<script>alert(1)</script>\n\n<div onclick="x()">hi</div>',
  math: 'Inline $a^2 + b^2$ and\n\n$$\n\\frac{1}{2}\n$$',
  callouts: ':::callout{tone="warn"}\nCareful.\n:::',
  frontmatter: '---\ntitle: x\n---\n\n# Body',
  'wiki links': 'See [[Other doc]].',
  mermaid: '```mermaid\ngraph TD; A-->B\n```',
};

describe('the doc render thread', () => {
  // Purpose: the one fix that covers every shape. With the pre-parse bounds
  // bypassed, a doc the parser would take seconds over is refused at the budget.
  it('refuses a doc that runs past the budget, within it, while the server keeps running', async () => {
    expect(docRenderRefusal(LAZY_QUOTE)).toBe('doc_too_complex');
    // Warm the thread's file, so the clock below reads the render, not the first build.
    expect(await thread.pictures('x')).toEqual({ ok: true, value: [] });
    let ticks = 0;
    const ticker = setInterval(() => ticks++, 50);
    const started = performance.now();
    try {
      const result = await thread.page({
        markdown: LAZY_QUOTE,
        fallbackTitle: 'Plan',
        pictures: new Set(),
      });
      const took = performance.now() - started;
      expect(result).toEqual({ ok: false, reason: 'doc_too_complex' });
      expect(took).toBeGreaterThanOrEqual(DOC_RENDER_BUDGET_MS - 50);
      // The budget, plus the thread's start (libraries only, no doc yet).
      expect(took).toBeLessThan(DOC_RENDER_BUDGET_MS + 3_000);
    } finally {
      clearInterval(ticker);
    }
    // The server's own thread ran throughout: its timer fired all along.
    expect(ticks).toBeGreaterThanOrEqual(10);
  }, 30_000);

  // Purpose: a stopped thread really ends. A leak would keep parsing for seconds
  // past the budget, so the count would not reach zero in the wait below.
  it('ends every thread it stops, and each job takes its turn', async () => {
    const quick = testDocThread(200);
    const results = await Promise.all([1, 2, 3].map(() => quick.pictures(LAZY_QUOTE)));
    expect(results).toEqual(Array(3).fill({ ok: false, reason: 'doc_too_complex' }));
    await vi.waitFor(() => expect(liveDocRenderThreads()).toBe(0), { timeout: 1_000 });
  }, 30_000);

  // Purpose: moving the render changes nothing a reader sees.
  it.each(Object.entries(FIXTURES))(
    'renders %s exactly as in-process',
    async (_what, markdown) => {
      const pictures = new Set(['pics/a.png', 'pics/c.gif']);
      const result = await thread.page({ markdown, fallbackTitle: 'Plan', pictures });
      expect(result).toEqual({
        ok: true,
        value: renderDocPage({ markdown, fallbackTitle: 'Plan', pictures }),
      });
      expect(await thread.pictures(markdown)).toEqual({
        ok: true,
        value: docPicturePaths(markdown),
      });
    },
    30_000
  );

  // Purpose: the ticket's rule. No thread file, no parse on the server's thread.
  it('refuses the doc when the build has no thread file', async () => {
    const missing = createDocRenderThread(() =>
      Promise.reject(new Error('The doc renderer is missing from this build.'))
    );
    expect(await missing.pictures('# x')).toEqual({
      ok: false,
      reason: 'doc_render_unavailable',
    });
    const gone = createDocRenderThread(() =>
      Promise.resolve(path.join(import.meta.dirname, 'no-such-worker.cjs'))
    );
    expect(await gone.page({ markdown: '# x', fallbackTitle: 'x', pictures: new Set() })).toEqual({
      ok: false,
      reason: 'doc_render_unavailable',
    });
    await vi.waitFor(() => expect(liveDocRenderThreads()).toBe(0), { timeout: 1_000 });
  });
});
