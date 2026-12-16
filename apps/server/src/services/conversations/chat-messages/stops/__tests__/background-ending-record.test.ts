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
import { backgroundEndingReport } from '../../../../session/turn-cutoff/background-ended.js';
import {
  connectBackgroundEndingReporter,
  reportBackgroundEnded,
} from '../../../../runtimes/shared/background/background-endings.js';
import {
  resetBackgroundStopped,
  takeBackgroundStoppedForTurn,
} from '../../../../session/turn-cutoff/background-stopped.js';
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

  /** The chat's lines, as its windows read them. */
  const lines = (store = storeOver()) =>
    store
      .listBackgroundStopsOf('chat-wren-canonical')
      .map((row) => backgroundStopNotice(row).background);

  it('saves the line before the close and settles it in place once the outcome is known', async () => {
    const write = writerOver(storeOver());
    await write(ending({ outcome: 'pending' }));
    // Until it settles it reads as "some may still be running", never "stopped".
    expect(lines()).toEqual(['may-remain']);
    await write(ending({ outcome: 'ended' }));
    expect(lines()).toEqual(['ended']);
    // A late duplicate of the pending report never undoes the outcome.
    await write(ending({ outcome: 'pending' }));
    expect(lines()).toEqual(['ended']);
  });

  it('shows may-remain once when the server stopped between the save and the outcome', async () => {
    await writerOver(storeOver())(ending({ outcome: 'pending' }));
    // The restart: a new store over the same database, settled at boot.
    const restarted = storeOver();
    expect(restarted.settlePendingBackgroundStops()).toBe(1);
    expect(restarted.settlePendingBackgroundStops()).toBe(0);
    expect(lines(restarted)).toEqual(['may-remain']);
    expect(restarted.listBackgroundStopsOf('chat-wren-canonical')[0]!.text).toBe('may-remain');
  });

  it('withdraws the saved line when DorkOS turned out to end nothing', async () => {
    const write = writerOver(storeOver());
    await write(ending({ outcome: 'pending' }));
    await write(ending({ outcome: 'ended', jobs: 0 }));
    expect(lines()).toEqual([]);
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

  it('owes no note while the ending is still pending', () => {
    connectBackgroundEndingReporter(backgroundEndingReport(async () => {}));
    reportBackgroundEnded(ending({ outcome: 'pending' }));
    expect(takeBackgroundStoppedForTurn([], 'chat-wren')).toBeNull();
  });

  it('reports nothing for an ending found to hold no jobs before its close', async () => {
    const writer = vi.fn(async () => {});
    connectBackgroundEndingReporter(backgroundEndingReport(writer));
    reportBackgroundEnded(ending({ jobs: 0, outcome: 'pending' }));
    await Promise.resolve();
    expect(writer).not.toHaveBeenCalled();
    expect(takeBackgroundStoppedForTurn([], 'chat-wren')).toBeNull();
  });
});

describe('the note after a stopped turn took its work with it', () => {
  it('says the turn was stopped, never that a person stopped all of it', () => {
    const words = formatBackgroundStopped({ answer: 'ended', at: AT, jobs: 2, cause: 'turn-stop' });
    expect(words).toContain('2 background jobs');
    expect(words).toMatch(/turn that started it was stopped/);
    expect(words).not.toContain('A person stopped all');
  });
});
