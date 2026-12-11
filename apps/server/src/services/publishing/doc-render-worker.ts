/**
 * The doc renderer's own thread (DOR-5686): it parses a doc's markdown, so the
 * server's thread never does. `doc-render-thread.ts` starts one per job and
 * stops it when the job runs past its time, whatever the markdown's shape.
 *
 * It says it is ready once its libraries have loaded, takes one job, answers,
 * and ends. The CLI and desktop builds ship it as `doc-render-worker.cjs`
 * beside the server bundle.
 *
 * @module services/publishing/doc-render-worker
 */
import { parentPort } from 'node:worker_threads';
import { docPicturePaths, renderDocPage } from './doc-render.js';

/** One job: the pictures a doc names, or its whole page. */
export type DocRenderJob =
  | { readonly kind: 'pictures'; readonly markdown: string }
  | {
      readonly kind: 'page';
      readonly markdown: string;
      readonly fallbackTitle: string;
      readonly pictures: readonly string[];
      /** The most bytes the page may be; a bigger one is never posted back. */
      readonly maxBytes: number;
    };

/** What the thread posts: ready, or the job's answer. */
export type DocRenderMessage =
  | { readonly type: 'ready' }
  | { readonly type: 'pictures'; readonly pictures: string[] }
  | { readonly type: 'page'; readonly html: string }
  | { readonly type: 'too_complex' }
  | { readonly type: 'too_large' }
  | { readonly type: 'failed'; readonly message: string };

/** Run one job here, on this thread. */
function run(job: DocRenderJob): DocRenderMessage {
  try {
    if (job.kind === 'pictures') {
      return { type: 'pictures', pictures: docPicturePaths(job.markdown) };
    }
    const html = renderDocPage({
      markdown: job.markdown,
      fallbackTitle: job.fallbackTitle,
      pictures: new Set(job.pictures),
    });
    // Measured here, so a page that grew past the limit never crosses to the server's thread.
    if (Buffer.byteLength(html, 'utf8') > job.maxBytes) return { type: 'too_large' };
    return { type: 'page', html };
  } catch (error) {
    // Nesting can still run the parser out of stack: the doc is too complex.
    if (error instanceof RangeError) return { type: 'too_complex' };
    return { type: 'failed', message: error instanceof Error ? error.message : String(error) };
  }
}

const port = parentPort;
if (port) {
  port.once('message', (job: DocRenderJob) => port.postMessage(run(job)));
  port.postMessage({ type: 'ready' } satisfies DocRenderMessage);
}
