/**
 * A turn that starts while the mini apps' first scan runs waits for it,
 * boundedly, before its runtime builds its tool list; once the scan is done it
 * does not wait at all; and a Stop during the wait ends the turn before the
 * runtime is ever asked (`wait-for-turn-tools.ts`).
 *
 * The first start is the real readiness record, held by a stand-in manager
 * whose start the test settles. The runtime is a stand-in that records sends.
 *
 * @vitest-environment node
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { setTurnToolsWait, waitForTurnTools } from '../wait-for-turn-tools.js';
import {
  beginFirstStart,
  pendingFirstStart,
  waitForExtensions,
  whileStartingServerHalves,
} from '../../../extensions/boot/extension-readiness.js';

const reply: StreamEvent = { type: 'done', data: { sessionId: 's' } };

/** A runtime whose turns answer `done`, recording each send and each stop. */
function fakeRuntime() {
  const sendMessage = vi.fn(async function* (): AsyncGenerator<StreamEvent> {
    yield reply;
  });
  const interruptQuery = vi.fn(async () => ({ outcome: 'not-running' as const, runtime: 'codex' }));
  const runtime = { type: 'codex', sendMessage, interruptQuery } as unknown as AgentRuntime;
  return { runtime, sendMessage, interruptQuery };
}

/** A stand-in manager whose first start runs until `finish`. */
function startingManager(): { manager: object; finish: () => void } {
  const manager = {};
  let finish!: () => void;
  void beginFirstStart(manager, () => new Promise<void>((resolve) => (finish = resolve)));
  return { manager, finish };
}

async function collect(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const event of stream) out.push(event);
  return out;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

afterEach(() => {
  setTurnToolsWait(() => undefined);
});

describe('a turn that starts during the first mini-app scan', () => {
  it('reaches its runtime only once the scan is done', async () => {
    const { manager, finish } = startingManager();
    setTurnToolsWait(() => pendingFirstStart(manager));
    const { runtime, sendMessage } = fakeRuntime();

    const turn = collect(waitForTurnTools(runtime).sendMessage('s', 'hi'));
    await tick();
    expect(sendMessage).not.toHaveBeenCalled();

    finish();
    expect(await turn).toEqual([reply]);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('goes on without the mini apps once the bounded wait ends', async () => {
    const { manager } = startingManager();
    setTurnToolsWait(() => waitForExtensions(manager, 10).then(() => undefined));
    const { runtime, sendMessage } = fakeRuntime();

    expect(await collect(waitForTurnTools(runtime).sendMessage('s', 'hi'))).toEqual([reply]);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('does not wait at all once the scan is done', async () => {
    const { manager, finish } = startingManager();
    finish();
    await tick();

    expect(pendingFirstStart(manager)).toBeUndefined();
  });

  it('does not wait while the scan starts the mini apps themselves', async () => {
    const { manager } = startingManager();

    // A turn a mini app's own start begins would otherwise wait on itself.
    await whileStartingServerHalves(async () => {
      expect(pendingFirstStart(manager)).toBeUndefined();
    });
    expect(pendingFirstStart(manager)).toBeDefined();
  });

  it('ends at a Stop during the wait: never sent, and the stop acked', async () => {
    const { manager } = startingManager();
    setTurnToolsWait(() => pendingFirstStart(manager));
    const { runtime, sendMessage, interruptQuery } = fakeRuntime();
    const waiting = waitForTurnTools(runtime);

    const turn = collect(waiting.sendMessage('s', 'hi'));
    await tick();
    const receipt = await waiting.interruptQuery('s');

    expect(receipt).toEqual({ outcome: 'acked', runtime: 'codex' });
    expect(await turn).toEqual([
      {
        type: 'session_status',
        data: { sessionId: 's', terminalReason: 'interrupted', stopWasRequested: true },
      },
      { type: 'done', data: { sessionId: 's' } },
    ]);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(interruptQuery).not.toHaveBeenCalled();
  });

  it('passes a Stop through when no send is waiting', async () => {
    const { runtime, interruptQuery } = fakeRuntime();

    const receipt = await waitForTurnTools(runtime).interruptQuery('s');

    expect(receipt).toEqual({ outcome: 'not-running', runtime: 'codex' });
    expect(interruptQuery).toHaveBeenCalledWith('s');
  });
});
