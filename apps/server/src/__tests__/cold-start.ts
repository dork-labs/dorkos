/**
 * The time limit for a server test that boots something heavy in its own body: the
 * runtimes (`registerRuntimes`), the in-process test server, or a module graph loaded
 * fresh after `vi.resetModules()`.
 *
 * When such a test is the first in a cold worker, it pays for loading that code, and
 * vitest's 5s default fires with no assertion failing. Measured cold costs: the Codex
 * browser fixture 9-15s on CI shards and 11.9-14s alone on a Mac (#6190); a fresh module
 * graph plus the in-process server 14.8s on a Mac; the test runtime about 5s (room
 * hand-off tests). 30s is twice the worst of those, so a slow worker still passes and a
 * boot that truly hangs still fails in under a minute.
 *
 * Only tests that boot cold may use it; `cold-start-guard.test.ts` keeps the list. A
 * test that should be fast keeps the default, so a slowdown there still shows. A test
 * that is slow every run, not only when cold, sets its own limit instead.
 *
 * @module cold-start
 */
import { it, type TestFunction } from 'vitest';

/** The one time limit for a test or hook that boots cold. */
export const COLD_START_TIMEOUT_MS = 30_000;

/**
 * `it` with {@link COLD_START_TIMEOUT_MS}. Prettier wraps an `it` whose timeout is not a
 * number literal, so this keeps the test's body where it was.
 *
 * @param name - The test's name.
 * @param fn - The test.
 */
export function itColdStart(name: string, fn: TestFunction): void {
  it(name, fn, COLD_START_TIMEOUT_MS);
}
