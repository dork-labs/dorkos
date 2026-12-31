/**
 * What becomes of a record an agent computer could not save, or can never send
 * (step W20 S4a), end to end over its real outbox and the home's real
 * receiver. Only the link, the disk's refusal, the clock, and the home's
 * Activity and audit log are stand-ins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComputerRecord } from '@dorkos/shared/computer-records';
import { setSpaceTurns, spaceTurns, type SpaceTurns } from '@dorkos/shared/space-turn-port';
import { setRecordSinkSlot } from '../../../services/core/record-producer/record-producer.js';
import { KEPT_MAX } from '../../../services/core/session-relay/wire-clients/outbox/kept-until-taken.js';
import { UnsendableError } from '../../../services/core/session-relay/wire-clients/outbox/outbox-sink.js';
import {
  resetRecordPorts,
  setRecordPorts,
  type RecordPorts,
} from '../../../services/runs/records/index.js';
import { writeRecordsLost } from '../../../services/runs/records/setup-lines.js';
import { recordHeldTurn } from '../../../services/runtimes/claude-code/audit-tool-hooks.js';
import { forgetLiveRuns, holdLiveRun } from '../../../services/session/turn-port/live-runs.js';
import { composeRecordsHome, type RecordsHome } from '../../compose/computer-records-home.js';
import { AGENT, ComputerAndHome, HOST } from './computer-and-home.fixture.js';

const CHAT = 'chat-tide';

let both: ComputerAndHome;
let recordsHome: RecordsHome;
let before: SpaceTurns;
const held = vi.fn<NonNullable<RecordPorts['computerHeldTurn']>>(() => true);

/** A turn of the agent in the chat, on the computer. */
const turn = (runtime: string) => holdLiveRun(CHAT, both.run(CHAT, { runtime }));

beforeEach(() => {
  both = new ComputerAndHome();
  recordsHome = composeRecordsHome({
    turns: { agentOf: () => AGENT, get: () => undefined },
    agents: { placementOf: async () => undefined },
    marks: both.heldHere,
  });
  before = spaceTurns();
  setSpaceTurns({
    ...before,
    toolCalls: { ...before.toolCalls, ...recordsHome.spaceTurns.toolCalls },
  });
  held.mockClear();
  setRecordPorts({
    computerHeldTurn: held,
    agentOf: (id) => (id === AGENT ? { name: 'Tide', path: '/agents/tide' } : undefined),
    computerName: (host) => (host === HOST ? 'Tide box' : undefined),
  });
});

afterEach(() => {
  both.homeIsAway();
  setSpaceTurns(before);
  recordsHome.close();
  setRecordSinkSlot(undefined);
  resetRecordPorts();
  forgetLiveRuns();
  vi.useRealTimers();
});

describe('the line about records a computer lost', () => {
  it.each([
    [
      1,
      '2026-12-28T14:02:10Z',
      '2026-12-28T14:02:40Z',
      '1 record of agents’ work, Dec 28, 14:02 UTC',
    ],
    [
      2,
      '2026-12-28T14:02:00Z',
      '2026-12-28T14:10:00Z',
      '2 records of agents’ work, Dec 28, 14:02 to 14:10 UTC',
    ],
    [
      3,
      '2026-12-28T23:58:00Z',
      '2026-12-29T00:05:00Z',
      '3 records of agents’ work, Dec 28, 23:58 to Dec 29, 00:05 UTC',
    ],
  ])('says how many and when: %i', (count, first, last, words) => {
    const emit = vi.fn<NonNullable<RecordPorts['activity']>['emit']>(async () => {});
    const [firstAt, lastAt] = [Date.parse(first), Date.parse(last)];
    writeRecordsLost(
      {
        kind: 'records_lost',
        actor: { kind: 'runtime', runtime: 'dorkos' },
        at: lastAt,
        count,
        firstAt,
        lastAt,
      },
      { activity: { emit } },
      HOST
    );
    expect(emit.mock.calls[0]![0].summary).toBe(
      `A linked computer lost ${words}. Its disk may be full, or a record could not be sent.`
    );
  });
});

describe('a tool call the computer could not save', () => {
  it('is tried once more as the computer stops', async () => {
    turn('codex');
    both.diskTakes = false;
    recordHeldTurn('codex', { sessionId: CHAT }, { kind: 'stopped', heldBy: 'mark' });
    both.diskTakes = true;
    both.keeper.close();
    await both.homeIsHere();
    expect(held).toHaveBeenCalledTimes(1);
  });

  it('is counted when it can never be sent, and what follows still goes', async () => {
    const emit = vi.fn<NonNullable<RecordPorts['activity']>['emit']>(async () => {});
    setRecordPorts({ activity: { emit } });
    turn('codex');
    both.keeper.record({ kind: 'beat_noted' } as unknown as ComputerRecord);
    recordHeldTurn('codex', { sessionId: CHAT }, { kind: 'stopped', heldBy: 'mark' });
    await both.homeIsHere();
    expect(held).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls.map(([line]) => line.summary)).toEqual([
      expect.stringMatching(/^Tide box lost 1 record of agents’ work, /u),
    ]);
    // A run its home can never hear of is counted the same way.
    both.keeper.lost();
    both.keeper.flush();
    await both.homeIsHere();
    expect(emit).toHaveBeenCalledTimes(2);
    // One its producer may not go on without is refused, not counted.
    expect(() =>
      both.keeper.record({ kind: 'mark_raised', required: true } as unknown as ComputerRecord)
    ).toThrow(UnsendableError);
  });

  it('is counted when too many wait, and the home writes one line once the disk works', async () => {
    const emit = vi.fn<NonNullable<RecordPorts['activity']>['emit']>(async () => {});
    setRecordPorts({ activity: { emit } });
    turn('codex');
    both.diskTakes = false;
    for (let i = 0; i < KEPT_MAX + 2; i += 1) {
      recordHeldTurn('codex', { sessionId: CHAT }, { kind: 'stopped', heldBy: 'mark' });
    }
    both.diskTakes = true;
    recordHeldTurn('codex', { sessionId: CHAT }, { kind: 'stopped', heldBy: 'mark' });
    recordHeldTurn('codex', { sessionId: CHAT }, { kind: 'stopped', heldBy: 'mark' });
    await both.homeIsHere();
    expect(held).toHaveBeenCalledTimes(KEPT_MAX + 2);
    expect(emit.mock.calls).toEqual([
      [
        expect.objectContaining({
          summary: expect.stringMatching(/^Tide box lost 2 records of agents’ work, /u),
          metadata: expect.objectContaining({ count: 2 }),
        }),
      ],
    ]);
  });

  it('is kept, and goes home once, before the ones after it', async () => {
    const toolCall = vi.fn<NonNullable<RecordPorts['toolCall']>>();
    setRecordPorts({ toolCall });
    turn('codex');
    const call = (toolCallId: string) =>
      spaceTurns().toolCalls.record({
        runtime: 'codex',
        sessionId: CHAT,
        toolCallId,
        name: 'shell',
        input: '{}',
        actor: { accountId: 'acct-tide', kind: 'agent', name: 'Tide' },
        outcome: 'ok',
      });
    both.diskTakes = false;
    expect(call('c-1')).toBe(true);
    both.diskTakes = true;
    expect(call('c-2')).toBe(true);
    await both.homeIsHere();
    expect(toolCall.mock.calls.map(([sent]) => sent.toolCallId)).toEqual(['c-1', 'c-2']);
  });

  it('is not written inside a transaction that could still undo it', async () => {
    turn('codex');
    const stop = () =>
      recordHeldTurn('codex', { sessionId: CHAT }, { kind: 'stopped', heldBy: 'mark' });
    both.diskTakes = false;
    stop();
    both.diskTakes = true;
    expect(() =>
      both.computerDb.transaction(() => {
        stop();
        throw new Error('undone');
      })
    ).toThrow('undone');
    both.keeper.flush();
    await both.homeIsHere();
    expect(held).toHaveBeenCalledTimes(2);
  });

  it('is tried again with no later call to carry it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    turn('codex');
    both.diskTakes = false;
    recordHeldTurn('codex', { sessionId: CHAT }, { kind: 'stopped', heldBy: 'mark' });
    both.diskTakes = true;
    await vi.advanceTimersByTimeAsync(5_000);
    await both.homeIsHere();
    expect(held).toHaveBeenCalledTimes(1);
  });
});
