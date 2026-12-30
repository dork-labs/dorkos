/**
 * @vitest-environment node
 *
 * A space's monthly limit on teammates' turns, asked before a turn goes to
 * another computer (W20): over the home startup composes and a computer on the
 * wire (`two-computers-rig.ts`). A refused turn is never sent, and whoever
 * started it hears what a Mac's own refused turn says.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { TEAMMATE_LIMIT } from '../../../services/core/turn-power/__tests__/teammate-turn.fixture.js';
import { ceilingForCarryOn } from '../../../services/core/turn-power/carry-on-ceiling.js';
import { setChatTurnRecordDb } from '../../../services/core/turn-power/chat-row/chat-turn-record.js';
import {
  setTeammateSpaceGate,
  TEAMMATE_LIMIT_REFUSAL,
} from '../../../services/core/turn-power/teammate-mark.js';
import { getRunRecord } from '../../../services/runs/index.js';
import { runTurnEvents } from '../../../services/runs/run-turn-stream.js';
import { TestHome } from './two-computers-rig.js';

vi.setConfig({ testTimeout: 60_000 });

let home: TestHome;
beforeAll(async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  home = await TestHome.start();
  setChatTurnRecordDb(home.db);
}, 60_000);
afterEach(() => {
  setTeammateSpaceGate(null);
  home.retire();
});
afterAll(() => {
  setChatTurnRecordDb(undefined);
  home?.stop();
  vi.useRealTimers();
});

/** The space of the room the mark names is at its limit. */
const limitReached = () => setTeammateSpaceGate((roomId) => roomId !== 'room-ops');

/** A turn DorkOS starts in the chat, held to `bound`; its run, and what its caller hears. */
function start(
  agentId: string,
  chat: string,
  bound: { permissionCeiling?: TurnPermissionCeiling }
) {
  const { port } = getRunRecord()!;
  const { runId } = port.start({
    sessionId: chat,
    agentId,
    content: 'Go on.',
    origin: { kind: 'resume' },
    tier: 'owner',
    ...bound,
  } as never);
  const heard = (async () => {
    for await (const _event of runTurnEvents(port, runId, { notStarted: () => 'not started' })) {
      // drain
    }
    return 'ran';
  })().catch((error: Error) => error.message);
  return { runId, heard };
}

it('refuses a turn that was already waiting when the limit was reached', async () => {
  const { a, agentId } = await home.twoComputers();
  a.cut();
  await home.pass(120_000);
  const { runId, heard } = start(agentId, randomUUID(), { permissionCeiling: TEAMMATE_LIMIT });
  await home.pass(5_000);
  expect(home.run(runId)).toMatchObject({ status: 'queued', waitReason: 'computer_away' });

  limitReached();
  a.back();
  await home.until(() => home.run(runId)?.status !== 'queued', 300_000);
  expect(home.run(runId)?.ending).toBe('refused');
  expect(await heard).toBe(TEAMMATE_LIMIT_REFUSAL);
  expect(a.ran(runId)).toBe(false);
});

it('refuses a later turn that only carries the mark, and no turn without one', async () => {
  const { a, agentId } = await home.twoComputers();
  const chat = randomUUID();
  const first = start(agentId, chat, { permissionCeiling: TEAMMATE_LIMIT });
  await home.begin(a, { runId: first.runId, chat, agentId });
  await home.answer(a.fact({ kind: 'ended', runId: first.runId, ending: 'completed' } as never));
  await home.settle();

  limitReached();
  const later = start(agentId, chat, ceilingForCarryOn(chat));
  await home.until(() => home.run(later.runId)?.ending === 'refused', 60_000);
  expect(await later.heard).toBe(TEAMMATE_LIMIT_REFUSAL);
  expect(a.ran(later.runId)).toBe(false);

  const clean = randomUUID();
  const { runId } = start(agentId, clean, {});
  await home.begin(a, { runId, chat: clean, agentId });
  expect(a.ran(runId)).toBe(true);
});

it('sends nothing while the limit can’t be read', async () => {
  const { a, agentId } = await home.twoComputers();
  setTeammateSpaceGate(() => {
    throw new Error('disk I/O error');
  });
  const { runId, heard } = start(agentId, randomUUID(), { permissionCeiling: TEAMMATE_LIMIT });
  await home.until(() => home.run(runId)?.status === 'cancelled', 3_600_000);
  expect(await heard).toBe('not started');
  expect(a.ran(runId)).toBe(false);
});
