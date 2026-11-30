/**
 * The line a chat keeps when DorkOS itself ends its background work, and the
 * one-time note its next turn carries (DOR-3844).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AdditionalContext } from '@dorkos/shared/additional-context';
import { ChatMessageStore } from '../../chat-message-store.js';
import { backgroundEndingWriter, backgroundStopNotice } from '../background-stop-record.js';
import type { BackgroundEnding } from '@dorkos/shared/agent-runtime';
import { backgroundEndingReport } from '../../../turn-cutoff/background-ended.js';
import {
  connectBackgroundEndingReporter,
  reportBackgroundEnded,
} from '../../../../runtimes/shared/background/background-endings.js';
import {
  resetBackgroundStopped,
  takeBackgroundStoppedForTurn,
} from '../../../turn-cutoff/background-stopped.js';
import { formatBackgroundStopped } from '../../../../runtimes/shared/prose/background-stopped-block.js';

const AT = Date.UTC(2026, 10, 30, 21, 0, 0);
let db: ReturnType<typeof createTestDb>;
let clock = AT;
const storeOver = () => new ChatMessageStore(db, () => new Date((clock += 1000)));

const ending = (over: Partial<BackgroundEnding> = {}): BackgroundEnding => ({
  sessionId: 'chat-wren',
  reason: 'ceiling',
  jobs: 2,
  outcome: 'ended',
  at: AT,
  ...over,
});

const writerOver = (store: ChatMessageStore, announce = vi.fn()) =>
  backgroundEndingWriter({ store, canonicalId: async () => 'chat-wren-canonical', announce });

beforeEach(() => {
  db = createTestDb();
  resetBackgroundStopped();
});
afterEach(() => connectBackgroundEndingReporter(undefined));

describe('backgroundEndingWriter', () => {
  it.each(['ceiling', 'reclaim', 'pause', 'credits'] as const)(
    'saves one line for a %s ending, with why and how many jobs',
    async (reason) => {
      const store = storeOver();
      const announce = vi.fn();
      await writerOver(store, announce)(ending({ reason, outcome: 'may-remain' }));
      const rows = store.listBackgroundStopsOf('chat-wren-canonical');
      expect(rows.map(backgroundStopNotice)).toEqual([
        {
          id: `background-end-chat-wren-canonical-${reason}-${AT}`,
          background: 'may-remain',
          ending: reason,
          jobs: 2,
          at: rows[0]!.createdAt,
        },
      ]);
      expect(announce).toHaveBeenCalledWith('chat-wren');
    }
  );

  it('writes the line once, even when reported again after a restart', async () => {
    await writerOver(storeOver())(ending());
    // A new store over the same database is what a restart leaves.
    const restarted = storeOver();
    const announce = vi.fn();
    await writerOver(restarted, announce)(ending());
    expect(restarted.listBackgroundStopsOf('chat-wren-canonical')).toHaveLength(1);
    expect(announce).not.toHaveBeenCalled();
  });

  it('keeps two endings of one chat as two lines', async () => {
    const write = writerOver(storeOver());
    await write(ending());
    await write(ending({ reason: 'pause', at: AT + 60_000 }));
    expect(storeOver().listBackgroundStopsOf('chat-wren-canonical')).toHaveLength(2);
  });
});

describe('reportBackgroundEnded', () => {
  it('owes the next turn a note saying why, then hands the ending to the line', async () => {
    const written: BackgroundEnding[] = [];
    connectBackgroundEndingReporter(backgroundEndingReport(async (e) => void written.push(e)));
    reportBackgroundEnded(ending({ reason: 'pause', outcome: 'may-remain' }));
    await vi.waitFor(() => expect(written).toHaveLength(1));

    const bag: AdditionalContext = [];
    const data = takeBackgroundStoppedForTurn(bag, 'chat-wren');
    expect(data).toEqual({ answer: 'may-remain', at: AT, reason: 'pause', jobs: 2 });
    const note = formatBackgroundStopped(data!);
    expect(note).toContain('DorkOS stopped');
    expect(note).toContain('because this agent was paused');
    expect(note).toContain('some of it may still be running');
    // Once: the next turn after that is told nothing.
    expect(takeBackgroundStoppedForTurn([], 'chat-wren')).toBeNull();
  });

  it('reports nothing for an ending that held no jobs', async () => {
    const writer = vi.fn(async () => {});
    connectBackgroundEndingReporter(backgroundEndingReport(writer));
    reportBackgroundEnded(ending({ jobs: 0 }));
    await Promise.resolve();
    expect(writer).not.toHaveBeenCalled();
    expect(takeBackgroundStoppedForTurn([], 'chat-wren')).toBeNull();
  });
});
