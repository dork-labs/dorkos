/**
 * The lines a person reads about a run on another computer (spec
 * `space-computer-contract` §5.2 items 7 and 8; step W17, O13, D14, D15): a
 * reply under way when the home lost touch, a run that computer's restart
 * ended, a live run the home cannot hear about, and a restored draft that
 * says why its words came back and whether the agent did answer them. The
 * computer is named as the home names it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq, turnRuns, type Db } from '@dorkos/db';
import type { QueuedMessage } from '@dorkos/shared/schemas';
import { createTestDb } from '@dorkos/test-utils/db';
import { EffectStore } from '../../effects/effect-store.js';
import { RunStore } from '../../run-store.js';
import { chatRunsOf, installRunComputerNames, installRunLiveness } from '../../run-view.js';
import { remoteRunOwner } from '../../wire-receipts/remote-owner.js';
import { withDraftLines } from '../remote-drafts.js';
import { installRemoteRunRouting, remoteRunLiveness } from '../remote-run-face.js';

const HOST = 'dork:host:01HZY8X3K7Q4M2N6P9R5T1V0WH';
const BOOT = '01HZY8X3K7Q4M2N6P9R5T1V0WK';
const CHAT = 'chat-remote-lines';

let db: Db;
let store: RunStore;
let effects: EffectStore;
let liveness: 'live' | 'not_live' | 'unknown';

beforeEach(() => {
  db = createTestDb();
  store = new RunStore(db, { epoch: 'home-boot' });
  effects = new EffectStore(db);
  liveness = 'live';
  installRunComputerNames((hostRef) => (hostRef === HOST ? 'Studio box' : undefined));
  installRunLiveness(remoteRunLiveness);
  installRemoteRunRouting({
    leases: { currentSend: () => undefined },
    controlsOf: () => ({
      stop: async () => ({ outcome: 'closed', runtime: 'codex' }),
      answer: async () => true,
      isLive: () => liveness,
    }),
  });
});
afterEach(() => {
  installRunComputerNames(() => undefined);
  installRunLiveness(null);
  installRemoteRunRouting(null);
});

/** A run of the chat on the computer, as given. */
function remoteRun(set: Partial<typeof turnRuns.$inferInsert>): string {
  const run = store.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
  db.update(turnRuns)
    .set({ ownerEpoch: remoteRunOwner(HOST, BOOT), ...set })
    .where(eq(turnRuns.id, run.id))
    .run();
  return run.id;
}

const shown = () => chatRunsOf(store, effects, CHAT).at(-1);

describe('a run on another computer’s line, naming it as the home does', () => {
  it('O13: a reply under way when the home lost touch reads as of unknown outcome', () => {
    remoteRun({ status: 'ended', ending: 'lost_contact', deliveredAt: '2026-12-24T12:00:00.000Z' });
    expect(shown()).toMatchObject({ notice: 'lost_contact_unknown', computerName: 'Studio box' });
  });

  it('O13: words that never reached the agent show no run line: their draft says it', () => {
    remoteRun({ status: 'ended', ending: 'lost_contact' });
    expect(shown()?.notice).toBeNull();
  });

  it('O12: a reply that computer’s restart ended says so, never that DorkOS restarted', () => {
    remoteRun({ status: 'ended', ending: 'process_died', deliveredAt: '2026-12-24T12:00:00.000Z' });
    expect(shown()?.notice).toBe('computer_restarted');
  });

  it('D14: a live run the home cannot hear about waits on its computer, and loses the line once heard', () => {
    remoteRun({ status: 'running' });
    liveness = 'unknown';
    expect(shown()?.notice).toBe('waiting_on_computer');
    liveness = 'live';
    expect(shown()?.notice).toBeNull();
  });

  it('D14: waits on its computer too while startup has supplied no read of it, and this Mac’s run does not', () => {
    installRunLiveness(null);
    const away = remoteRun({ status: 'running' });
    expect(shown()?.notice).toBe('waiting_on_computer');
    db.update(turnRuns).set({ ownerEpoch: 'home-boot' }).where(eq(turnRuns.id, away)).run();
    expect(shown()?.notice).toBeNull();
  });

  it('is marked as on another computer from its owner alone, whether or not it has a name', () => {
    installRunComputerNames(() => undefined);
    remoteRun({ status: 'running' });
    expect(shown()).toMatchObject({ onAnotherComputer: true });
    expect(shown()?.computerName).toBeUndefined();
  });

  it('names no computer for a run of this computer', () => {
    const run = store.create({ chatKey: CHAT, status: 'queued', openedBy: 'caller', origin: null });
    db.update(turnRuns)
      .set({ status: 'ended', ending: 'process_died' })
      .where(eq(turnRuns.id, run.id))
      .run();
    expect(shown()?.computerName).toBeUndefined();
    expect(shown()?.onAnotherComputer).toBeUndefined();
  });
});

describe('a restored draft of a chat on another computer (O13, D15)', () => {
  const draft = (id: string): QueuedMessage => ({
    id,
    content: 'Ship it',
    disposition: 'queue',
    enqueuedAt: 1,
    enqueuedBy: 'web-1',
    restored: true,
  });

  it('says why its words came back, and names the computer', () => {
    const lost = remoteRun({ status: 'ended', ending: 'lost_contact' });
    const restarted = remoteRun({ status: 'ended', ending: 'process_died' });
    expect(
      withDraftLines(store.frozen, [draft(lost), draft(restarted)], () => 'Studio box')
    ).toEqual([
      { ...draft(lost), restoredFrom: { why: 'lost_contact', computerName: 'Studio box' } },
      {
        ...draft(restarted),
        restoredFrom: { why: 'computer_restarted', computerName: 'Studio box' },
      },
    ]);
  });

  it('says its computer could not start it, once the home gave up sending it (W20)', () => {
    const run = (count: number) =>
      remoteRun({
        status: 'cancelled',
        ownerEpoch: null,
        endingDetail: JSON.stringify({
          cancelledBecause: 'start_failed',
          unsavedStarts: { hostId: HOST, count, nextAt: 0 },
        }),
      });
    const lines = withDraftLines(store.frozen, [draft(run(8)), draft(run(2))], () => 'Studio box');
    expect(lines.map((row) => row.restoredFrom)).toEqual([
      { why: 'start_failed', computerName: 'Studio box' },
      undefined,
    ]);
  });

  it('is marked answered once a late fact says the turn did complete, and is never sent by itself', () => {
    const lost = remoteRun({
      status: 'ended',
      ending: 'lost_contact',
      endingDetail: JSON.stringify({
        late: [{ kind: 'started' }, { kind: 'ended', ending: 'completed' }],
      }),
    });
    const [row] = withDraftLines(store.frozen, [draft(lost)], () => undefined);
    expect(row).toMatchObject({
      restored: true,
      answeredLate: true,
      restoredFrom: { why: 'lost_contact' },
    });
    expect(row!.restoredFrom!.computerName).toBeUndefined();
  });

  it('is not marked answered for a late start alone', () => {
    const lost = remoteRun({
      status: 'ended',
      ending: 'lost_contact',
      endingDetail: JSON.stringify({ late: [{ kind: 'started' }] }),
    });
    expect(
      withDraftLines(store.frozen, [draft(lost)], () => undefined)[0]!.answeredLate
    ).toBeUndefined();
  });
});
