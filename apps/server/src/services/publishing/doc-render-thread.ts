/**
 * A doc's markdown is parsed off the server's thread, with a hard time limit
 * (DOR-5686). The parser's work grows faster than its input for some shapes,
 * and `docRenderRefusal` only bounds the shapes someone has found; this bounds
 * every shape. Each job gets its own worker thread (`doc-render-worker.ts`);
 * one that runs past {@link DOC_RENDER_BUDGET_MS} is stopped and the doc is
 * refused as `doc_too_complex`.
 *
 * - **The clock** starts once the thread has loaded its libraries and is
 *   handed the markdown, so a slow start never counts against a doc. A thread
 *   that does not start in {@link DOC_RENDER_START_MS} is stopped too.
 * - **No fallback.** When the thread's file is missing from the build, or the
 *   thread cannot start, the doc is refused as `doc_render_unavailable`; it is
 *   never parsed on the server's thread instead.
 * - **A few at a time.** At most {@link DOC_RENDER_MAX_THREADS} threads run;
 *   later jobs wait for one to finish, so many docs at once cannot take every
 *   core.
 *
 * Boot finds the thread's file (`core/child-bundle`, from
 * {@link docRenderWorkerBundle}) and hands the finder in, so this domain
 * imports no other domain's code.
 *
 * @module services/publishing/doc-render-thread
 */
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { ChildBundle } from '../core/child-bundle/child-bundle.js';
import type { DocRenderJob, DocRenderMessage } from './doc-render-worker.js';

/** The most time one doc's parse and render may take, in ms. */
export const DOC_RENDER_BUDGET_MS = 2_000;

/** The most time a thread may take to load its libraries, in ms. No doc is in it yet. */
export const DOC_RENDER_START_MS = 15_000;

/** The most threads that render at once. */
export const DOC_RENDER_MAX_THREADS = 2;

/** The file name the production builds emit beside the server bundle. */
export const DOC_RENDER_WORKER_FILE = 'doc-render-worker.cjs';

/** Memory one thread may use. A doc is at most 256 KiB, so this is generous. */
const RESOURCE_LIMITS = { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 };

/** Why a doc could not be rendered on its thread. */
export type DocThreadRefusal = 'doc_too_complex' | 'doc_render_unavailable';

/** A job's answer, or why there is none. */
export type DocThreadResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: DocThreadRefusal };

/**
 * Where the thread's file is, for `resolveChildBundle`: the shipped sibling of
 * the server bundle, or this folder's source, bundled for development.
 *
 * @param dorkHome - The data directory, whose cache holds a development bundle.
 */
export function docRenderWorkerBundle(dorkHome: string): ChildBundle {
  return {
    fileName: DOC_RENDER_WORKER_FILE,
    sources: ['doc-render-worker.ts', 'doc-render-worker.js'],
    devCacheDir: path.join(dorkHome, 'cache', 'doc-render'),
    moduleUrl: import.meta.url,
    description: 'The doc renderer',
  };
}

/** A doc's parse and render, each on its own thread, against the clock. */
export interface DocRenderThread {
  /**
   * Every picture the markdown names inside its own folder (`docPicturePaths`).
   *
   * @param markdown - The doc's source.
   */
  pictures(markdown: string): Promise<DocThreadResult<string[]>>;
  /**
   * The whole `index.html` of a doc's page (`renderDocPage`).
   *
   * @param opts - The doc's markdown, the title when it has no heading, and the pictures the copy holds.
   */
  page(opts: {
    markdown: string;
    fallbackTitle: string;
    pictures: ReadonlySet<string>;
  }): Promise<DocThreadResult<string>>;
}

/** Threads started and not yet ended. */
let live = 0;

/** Threads holding a slot, and the jobs waiting for one. */
let running = 0;
const waiting: Array<() => void> = [];

/** How many render threads are running now: zero once every job has ended. */
export function liveDocRenderThreads(): number {
  return live;
}

async function takeSlot(): Promise<void> {
  while (running >= DOC_RENDER_MAX_THREADS) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  running++;
}

function giveSlot(): void {
  running--;
  waiting.shift()?.();
}

/** The answer to a job, from the thread's reply. */
type Outcome = DocThreadResult<DocRenderMessage> | Error;

const TOO_COMPLEX = { ok: false, reason: 'doc_too_complex' } as const;
const UNAVAILABLE = { ok: false, reason: 'doc_render_unavailable' } as const;

/**
 * Run one job on a new thread and settle once: its answer, a refusal when it
 * runs out of time or memory, or the error it failed with. The thread is
 * stopped as soon as the job settles; it ends after that, and {@link live}
 * counts it until it has.
 */
function runOnThread(file: string, job: DocRenderJob, budgetMs: number): Promise<Outcome> {
  return new Promise((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(file, { execArgv: [], resourceLimits: RESOURCE_LIMITS });
    } catch {
      resolve(UNAVAILABLE);
      return;
    }
    live++;
    let started = false;
    let settled = false;
    let timer: NodeJS.Timeout;
    const settle = (outcome: Outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Stops a parse mid-run: a busy thread is ended where it stands.
      void worker.terminate();
      resolve(outcome);
    };
    timer = setTimeout(() => settle(UNAVAILABLE), DOC_RENDER_START_MS);
    worker.on('message', (message: DocRenderMessage) => {
      if (message.type === 'ready') {
        if (started) return;
        started = true;
        clearTimeout(timer);
        timer = setTimeout(() => settle(TOO_COMPLEX), budgetMs);
        worker.postMessage(job);
        return;
      }
      if (message.type === 'too_complex') settle(TOO_COMPLEX);
      else if (message.type === 'failed') settle(new Error(message.message));
      else settle({ ok: true, value: message });
    });
    worker.on('error', (error: Error & { code?: string }) => {
      if (!started) settle(UNAVAILABLE);
      else if (error.code === 'ERR_WORKER_OUT_OF_MEMORY' || error instanceof RangeError) {
        settle(TOO_COMPLEX);
      } else settle(error);
    });
    worker.on('exit', () => {
      live--;
      settle(started ? new Error('The doc renderer stopped before it answered.') : UNAVAILABLE);
    });
  });
}

/** Run one job off the server's thread, in turn, within the budget. */
async function render(
  job: DocRenderJob,
  workerFile: () => Promise<string>,
  budgetMs: number
): Promise<DocThreadResult<DocRenderMessage>> {
  let file: string;
  try {
    file = await workerFile();
  } catch {
    // A build without the thread refuses the doc; it never parses here instead.
    return UNAVAILABLE;
  }
  await takeSlot();
  try {
    const outcome = await runOnThread(file, job, budgetMs);
    if (outcome instanceof Error) throw outcome;
    return outcome;
  } finally {
    giveSlot();
  }
}

/**
 * The doc render thread over one way of finding its file.
 *
 * @param workerFile - Finds the thread's file; a rejection refuses the doc.
 * @param budgetMs - The parse budget; tests narrow it.
 */
export function createDocRenderThread(
  workerFile: () => Promise<string>,
  budgetMs: number = DOC_RENDER_BUDGET_MS
): DocRenderThread {
  return {
    async pictures(markdown) {
      const result = await render({ kind: 'pictures', markdown }, workerFile, budgetMs);
      if (!result.ok) return result;
      if (result.value.type !== 'pictures')
        throw new Error('The doc renderer answered out of turn.');
      return { ok: true, value: result.value.pictures };
    },
    async page(opts) {
      const job: DocRenderJob = {
        kind: 'page',
        markdown: opts.markdown,
        fallbackTitle: opts.fallbackTitle,
        pictures: [...opts.pictures],
      };
      const result = await render(job, workerFile, budgetMs);
      if (!result.ok) return result;
      if (result.value.type !== 'page') throw new Error('The doc renderer answered out of turn.');
      return { ok: true, value: result.value.html };
    },
  };
}
