/**
 * The doc render thread as boot wires it, for tests: the thread's file found
 * through `core/child-bundle` (a development bundle in a temp cache), so a test
 * renders on a real worker thread.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { resolveChildBundle } from '../../core/child-bundle/child-bundle.js';
import {
  createDocRenderThread,
  docRenderWorkerBundle,
  type DocRenderThread,
} from '../doc-render-thread.js';

/** One cache per test process: the bundle is built once and reused. */
const cache = mkdtempSync(path.join(tmpdir(), 'doc-render-cache-'));

/** Finds the thread's file as boot does. */
export const docRenderWorkerFile = () => resolveChildBundle(docRenderWorkerBundle(cache));

/**
 * A doc render thread on a real worker.
 *
 * @param budgetMs - The parse budget; the shipped one when absent.
 */
export function testDocThread(budgetMs?: number): DocRenderThread {
  return createDocRenderThread(docRenderWorkerFile, budgetMs);
}
