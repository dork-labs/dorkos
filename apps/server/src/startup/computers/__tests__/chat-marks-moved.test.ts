/**
 * @vitest-environment node
 *
 * A chat's marks when its agent moves between computers and the home never
 * restarts (spec `space-computer-contract` §6.5; step W18). Over the home
 * startup composes and two computers on the wire (`two-computers-rig.ts`).
 */
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { TEAMMATE_LIMIT } from '../../../services/core/turn-power/__tests__/teammate-turn.fixture.js';
import { ceilingForCarryOn } from '../../../services/core/turn-power/carry-on-ceiling.js';
import { setChatTurnRecordDb } from '../../../services/core/turn-power/chat-row/chat-turn-record.js';
import { getRunRecord } from '../../../services/runs/index.js';
import { runMarksOf } from '../../../services/runs/remote-runs/run-bounds.js';
import { addOutsiderMark } from '../../../services/runs/turn-levels/run-marks.js';
import { TestHome, type LinkedBox } from './two-computers-rig.js';

vi.setConfig({ testTimeout: 60_000 });

let home: TestHome;
beforeAll(async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  home = await TestHome.start();
  setChatTurnRecordDb(home.db);
}, 60_000);
afterEach(() => home.retire());
afterAll(() => {
  setChatTurnRecordDb(undefined);
  home?.stop();
  vi.useRealTimers();
});

const store = () => getRunRecord()!.store;

/** Ask for a turn DorkOS starts in the chat, as a wake or a report back does; its run. */
function wake(
  agentId: string,
  chat: string,
  bound: { permissionCeiling?: TurnPermissionCeiling } = ceilingForCarryOn(chat)
): string {
  return getRunRecord()!.port.start({
    sessionId: chat,
    agentId,
    content: 'Go on.',
    origin: { kind: 'resume' },
    tier: 'owner',
    ...bound,
  } as never).runId;
}

/** Wait for `box` to take the run, and take it to its end. */
async function runOn(box: LinkedBox, run: { runId: string; chat: string; agentId: string }) {
  await home.begin(box, run);
  await home.answer(box.fact({ kind: 'ended', runId: run.runId, ending: 'completed' } as never));
  await home.settle();
}

it('keeps outside words and a teammate’s limit on a chat whose agent moved away and back', async () => {
  const { a, b, agentId } = await home.twoComputers();
  const chat = randomUUID();
  const first = wake(agentId, chat, { permissionCeiling: TEAMMATE_LIMIT });
  await runOn(a, { runId: first, chat, agentId });
  const teammate = [{ roomId: 'room-ops', authorId: 'author-priya' }];
  expect(runMarksOf(store().frozen, first)).toEqual({ teammate });
  addOutsiderMark(store(), first);
  await home.settle();

  expect(home.move(agentId, b).ok).toBe(true);
  // The agent works on the other computer in a chat of its own, which carries nothing over.
  const other = randomUUID();
  const elsewhere = wake(agentId, other);
  await runOn(b, { runId: elsewhere, chat: other, agentId });
  expect(runMarksOf(store().frozen, elsewhere)).toEqual({});
  // A chat stays on the computer it began on, so its next turn waits for the agent to be back.
  const waiting = wake(agentId, chat);
  await home.pass(5_000);
  expect(home.run(waiting)).toMatchObject({ status: 'queued', waitReason: 'bound_elsewhere' });

  expect(home.move(agentId, a).ok).toBe(true);
  await runOn(a, { runId: waiting, chat, agentId });
  expect(b.ran(waiting)).toBe(false);
  expect(runMarksOf(store().frozen, waiting)).toEqual({ outsider: true, teammate });
});
