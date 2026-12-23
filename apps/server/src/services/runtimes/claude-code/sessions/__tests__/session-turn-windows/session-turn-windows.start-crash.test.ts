/**
 * session-turn-windows: a process that dies while a turn is starting (DOR-4724).
 * Shared setup lives in `./session-turn-windows.fixtures.ts`.
 */
import { describe, it, expect, vi } from 'vitest';
import { initMessage } from '../fake-pump-query.js';
import { CWD, harness, resultMessage, settled } from './session-turn-windows.fixtures.js';

// The dispatch that boots the process throws when the process dies before it
// is ready, and the window it opened was closed by that crash. The crash's
// `result` used to be held again and flushed into the next turn, so a turn
// that ran perfectly reported the old crash and ended twice. A program that
// cannot launch at all dies the same way, which the second case pins.
describe('a crash while a turn starts stays with that turn (DOR-4724)', () => {
  it.each([
    ['the process dies', 'the CLI went away'],
    [
      'the program fails to launch',
      'Claude Code native binary at /fake/claude exists but failed to launch',
    ],
  ])('lets the next turn start clean after %s', async (_case, reason) => {
    const h = harness();
    const failing = h.windows.dispatch([{ content: 'dies at start', messageId: 'm1' }], CWD);
    await vi.waitFor(() => expect(h.queries).toHaveLength(1));
    h.live().failStream(new Error(reason));
    await expect(failing).rejects.toThrow();

    const next = h.windows.dispatch([{ content: 'still there?', messageId: 'm2' }], CWD);
    await vi.waitFor(() => expect(h.queries).toHaveLength(2));
    h.live().emit(initMessage());
    await next;
    h.live().emit(resultMessage('m2'));

    await settled(h, 1);
    const windows = h.windowsOnStream();
    expect(windows).toHaveLength(1);
    expect(windows[0]!.types.filter((t) => t === 'turn_end')).toHaveLength(1);
    expect(h.streamEvents.flat().filter((e) => e.type === 'error')).toEqual([]);
    expect(h.streamEvents.flat().filter((e) => e.type === 'done')).toHaveLength(1);
  });
});
