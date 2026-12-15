/**
 * Whether a wake's turn is live (ADR 261214-165920, DOR-5702): what the to-do runner counts a
 * slot by. Over the real run record, outbox and launch path, so "live" is the run record's own
 * answer: saved and not yet made, made and not ended, or owed again after a restart.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WakeRequest } from '@dorkos/shared/turn-port';
import { wakeChat } from '../index.js';
import { wakeTurnLive } from '../effects/wake-turn-live.js';
import { wakeHarness, type WakeHarness } from './wake-harness.js';

const EPOCH = '01BOOTEPOCHLIVE00000000000';
const NEXT_EPOCH = '01BOOTEPOCHLIVE00000000001';

let h: WakeHarness;

function wake(eventId: string): WakeRequest {
  return {
    sourceKind: 'signin',
    eventId,
    start: {
      sessionId: h.sessionId,
      cwd: h.home,
      content: 'Pick the job back up.',
      origin: { kind: 'resume' },
      tier: 'owner',
    },
  };
}

const live = (eventId: string) => wakeTurnLive(h.record(), 'signin', eventId);

async function drain(): Promise<void> {
  for (let i = 0; i < 4; i++) await h.pass();
}

beforeEach(() => {
  h = wakeHarness({ epoch: EPOCH });
});

afterEach(async () => {
  await h.dispose();
});

it('is live from its save until its run ends, and never for a wake nobody saved', async () => {
  expect(live('never-saved')).toBe(false);
  expect(wakeChat(wake('event-1'))).toBe(true);
  expect(live('event-1')).toBe(true);
  await drain();
  expect(h.answered).toHaveLength(1);
  expect(live('event-1')).toBe(false);
});

it('stays live over a restart while its turn is still owed, and ends when that turn does', async () => {
  expect(wakeChat(wake('event-2'))).toBe(true);
  h.holdLaunches(new Promise<void>(() => {}));
  // The pass never ends: its hand-over waits on the launch until the process dies.
  void h.pass();
  await vi.waitFor(() => expect(h.record().port.list(h.sessionId)).toHaveLength(1));
  h.kill();
  h.boot(NEXT_EPOCH);
  expect(live('event-2')).toBe(true);
  await drain();
  for (let i = 0; i < 3 && h.answered.length === 0; i++) {
    h.advance(10 * 60_000);
    await drain();
  }
  expect(h.answered).toHaveLength(1);
  expect(live('event-2')).toBe(false);
});

it('stays live between a restart ending its run and the continuation recovery owes it', () => {
  const ended = { status: 'ended', attempt: 1, sessionId: 'chat-1', chainId: 'run-1' };
  let open = true;
  const record = {
    effects: {
      byKey: () => ({ state: 'done' }),
      hasOpen: (kind: string, chat: string) =>
        open && kind === 'continue_after_restart' && chat === 'chat-1',
    },
    store: {
      findByStartKey: () => ended,
      runsInChain: () => [{ ...ended, endingDetail: { restart: 'continued' } }],
      shownRunsOf: () => ({ open: [] }),
    },
  } as unknown as Parameters<typeof wakeTurnLive>[0];
  expect(wakeTurnLive(record, 'todo', 'turn-1')).toBe(true);
  open = false;
  expect(wakeTurnLive(record, 'todo', 'turn-1')).toBe(false);
});
