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
  DOC_RENDER_MAX_THREADS,
  DOC_RENDER_MAX_WAITING,
  createDocRenderThread,
  liveDocRenderThreads,
} from '../doc-render-thread.js';
import { testDocThread } from './doc-thread-fixture.js';

const thread = testDocThread();

/** No byte limit a test page comes near. */
const ROOMY = 10_000_000;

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
        maxBytes: ROOMY,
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

  // Purpose: a stopped thread really ends, and never more run than the cap: a
  // slot is handed on only once its thread has ended. A leak would keep parsing
  // for seconds past the budget, so the count would not reach zero below.
  it('ends every thread it stops, never runs more than the cap, and refuses past the queue', async () => {
    const quick = testDocThread(200);
    let most = 0;
    const watch = setInterval(() => (most = Math.max(most, liveDocRenderThreads())), 5);
    try {
      const jobs = DOC_RENDER_MAX_THREADS + DOC_RENDER_MAX_WAITING;
      const results = await Promise.all(
        Array.from({ length: jobs + 1 }, () => quick.pictures(LAZY_QUOTE))
      );
      const refused = (reason: string) => results.filter((r) => !r.ok && r.reason === reason);
      expect(refused('doc_too_complex')).toHaveLength(jobs);
      // The one past the queue is refused at once, never parsed.
      expect(refused('doc_render_unavailable')).toHaveLength(1);
    } finally {
      clearInterval(watch);
    }
    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThanOrEqual(DOC_RENDER_MAX_THREADS);
    await vi.waitFor(() => expect(liveDocRenderThreads()).toBe(0), { timeout: 1_000 });
  }, 60_000);

  // Purpose: a page that grew past the version's limit never crosses back whole.
  it('refuses a page past its byte limit on the thread', async () => {
    const page = {
      markdown: '# Plan\n\nSome text.',
      fallbackTitle: 'Plan',
      pictures: new Set<string>(),
    };
    expect(await thread.page({ ...page, maxBytes: 100 })).toEqual({
      ok: false,
      reason: 'page_too_large',
    });
    expect(await thread.page({ ...page, maxBytes: ROOMY })).toMatchObject({ ok: true });
  }, 30_000);

  // Purpose: moving the render changes nothing a reader sees.
  it.each(Object.entries(FIXTURES))(
    'renders %s exactly as in-process',
    async (_what, markdown) => {
      const pictures = new Set(['pics/a.png', 'pics/c.gif']);
      const result = await thread.page({
        markdown,
        fallbackTitle: 'Plan',
        pictures,
        maxBytes: ROOMY,
      });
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
    expect(
      await gone.page({ markdown: '# x', fallbackTitle: 'x', pictures: new Set(), maxBytes: ROOMY })
    ).toEqual({
      ok: false,
      reason: 'doc_render_unavailable',
    });
    await vi.waitFor(() => expect(liveDocRenderThreads()).toBe(0), { timeout: 1_000 });
  });
});
