/**
 * Which run a chat's turn is running now, as Claude Code's in-session tools
 * read it per call (spec `computer-side-starts-alone` §5.1, C11-2b): held by
 * the dispatcher's send for exactly as long as the turn runs, never left
 * behind, and moved with the chat on its canonical rename.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { StreamEvent } from '@dorkos/shared/types';
import { withRunTurn } from '../../message-dispatcher/turn-deps.js';
import type { TriggerTurnDeps } from '../../trigger-turn.js';
import {
  disposeProjector,
  getOrCreateProjector,
  rekeyProjector,
} from '../../session-state-projector.js';
import { chatTurnRunOf, forgetLiveRuns, holdLiveRun, liveRunOf } from '../live-runs.js';

const RUN_A = '01HZY8X3K7Q4M2N6P9R5T1V0WA';
const RUN_B = '01HZY8X3K7Q4M2N6P9R5T1V0WB';

afterEach(() => forgetLiveRuns());

/** A dispatched turn of `chat` under `runId` whose runtime reads the live run, then throws. */
async function throwingTurn(chat: string, runId: string): Promise<string | undefined> {
  let seen: string | undefined;
  const deps = {
    type: 'claude-code',
    getCapabilities: () => ({}),
    interruptQuery: async () => true,
    sendMessage: () =>
      (async function* (): AsyncGenerator<StreamEvent> {
        seen = liveRunOf(chat);
        throw new Error('the runtime fell over');
      })(),
  } as unknown as TriggerTurnDeps;
  await expect(async () => {
    for await (const _event of withRunTurn(deps, runId, {}).sendMessage(chat, 'hi', {})) {
      // drained
    }
  }).rejects.toThrow('the runtime fell over');
  return seen;
}

describe('the live run of a chat', () => {
  it('is the turn’s run while it runs, and a turn that throws leaves only its marker', async () => {
    expect(await throwingTurn('chat-live-1', RUN_A)).toBe(RUN_A);
    expect(liveRunOf('chat-live-1')).toBeUndefined();
    // The ended run's marker (C11-3): a later call names it, and the port judges it.
    expect(chatTurnRunOf('chat-live-1')).toMatchObject({ runId: RUN_A, ended: true });
  });

  it('rides the send as `runId`, and a send with no run record carries none (C16)', async () => {
    const sent: (string | undefined)[] = [];
    const deps = {
      type: 'claude-code',
      getCapabilities: () => ({}),
      interruptQuery: async () => true,
      sendMessage: (_chat: string, _text: string, opts?: { runId?: string }) =>
        (async function* (): AsyncGenerator<StreamEvent> {
          sent.push(opts?.runId);
        })(),
    } as unknown as TriggerTurnDeps;
    for await (const _ of withRunTurn(deps, RUN_A, {}).sendMessage('chat-run', 'hi', {})) void _;
    for await (const _ of withRunTurn(deps, undefined, {}).sendMessage('chat-run', 'hi', {}))
      void _;
    expect(sent).toEqual([RUN_A, undefined]);
  });

  it('is never cleared by an earlier turn letting go after a later one began', () => {
    const letGoA = holdLiveRun('chat-live-2', RUN_A);
    const letGoB = holdLiveRun('chat-live-2', RUN_B);
    letGoA();
    expect(liveRunOf('chat-live-2')).toBe(RUN_B);
    letGoB();
    expect(liveRunOf('chat-live-2')).toBeUndefined();
    expect(chatTurnRunOf('chat-live-2')).toMatchObject({ runId: RUN_B, ended: true });
    // The next turn overwrites the marker.
    holdLiveRun('chat-live-2', RUN_A);
    expect(chatTurnRunOf('chat-live-2')).toMatchObject({ runId: RUN_A, ended: false });
  });

  it('follows the chat’s canonical rename, and its turn still lets go of it there', () => {
    getOrCreateProjector('request-uuid-1');
    const letGo = holdLiveRun('request-uuid-1', RUN_A);
    rekeyProjector('request-uuid-1', 'canonical-1');
    expect(liveRunOf('canonical-1')).toBe(RUN_A);
    letGo();
    expect(liveRunOf('canonical-1')).toBeUndefined();
    expect(chatTurnRunOf('canonical-1')).toMatchObject({ runId: RUN_A, ended: true });
    disposeProjector('canonical-1');
  });
});
