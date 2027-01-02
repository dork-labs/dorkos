/**
 * The fork that lifts the folder lock (DOR-4358), pinned as designed.
 *
 * A cold load names the home's secrets with `**` patterns, which also lock
 * every folder under the home against rename and delete. When the home's
 * background scan lands, the next turn names them exactly and forks the
 * thread: that fork is what lifts the lock. Pinned so nobody "fixes" the fork
 * away and leaves the lock on. macOS only: only there are deep globs expanded.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { StreamEvent } from '@dorkos/shared/types';
import { makeAppServerHarness, PERSON_HOME } from '../../__tests__/app-server-harness.js';
import { renderedFiles } from '../../__tests__/fixtures/codex-seatbelt-glob.js';
import { throwawayFolders } from '../../__tests__/throwaway-folders.js';
import { settleBackgroundScans } from '../../policy/deep-glob-scan.js';

const harnesses: Array<ReturnType<typeof makeAppServerHarness>> = [];
afterEach(async () => {
  await Promise.all(harnesses.splice(0).map((h) => h.pool.shutdown()));
});

const texts = (events: StreamEvent[]) =>
  events
    .filter((e) => e.type === 'text_delta')
    .map((e) => (e.data as { text: string }).text)
    .join('');

it.runIf(process.platform === 'darwin')(
  'forks a loaded thread once when the home scan lands, so its secrets are named exactly',
  async () => {
    const h = makeAppServerHarness();
    harnesses.push(h);
    const folders = await throwawayFolders(h, false);
    const secret = path.join(folders.home, '.codex', 'auth.json');
    fs.mkdirSync(path.dirname(secret));
    fs.writeFileSync(secret, 'made-up');
    await h.run(folders.request({ sessionId: 's1' }));
    const first = h.bindings[0]!.threadId;
    await settleBackgroundScans(folders.home);
    const next = await h.run(folders.request({ sessionId: 's1', boundThreadId: first }));
    expect(texts(next)).toBe('pong');
    const fake = h.host.home(PERSON_HOME).processes[0]!;
    expect(fake.requestsOf('thread/fork')).toHaveLength(1);
    const forked = fake.requestsOf('thread/fork')[0]!.config as Record<string, unknown>;
    expect(renderedFiles(forked)[secret]).toBe('deny');
    expect(h.bindings.at(-1)).toMatchObject({ sessionId: 's1', replaces: first });
    // Nothing changes after that, so nothing forks again.
    await h.run(folders.request({ sessionId: 's1', boundThreadId: h.bindings.at(-1)!.threadId }));
    expect(fake.requestsOf('thread/fork')).toHaveLength(1);
  }
);
