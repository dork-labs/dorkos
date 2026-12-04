/**
 * T11b step 2 (DOR-5500, spec `turns-survive-restarts` §4.7, "Built in step
 * 2"): a page's events start through the port, over the real launch path,
 * dispatcher and run record (the hand-over-now world). Only the runtime and
 * the sources' own authority are doubles: a page's source here answers as the
 * real one does at its seams (its events at the claim, its budget, its turn
 * correlation).
 */
import { describe, expect, it } from 'vitest';
import { eq, sessionMessageAcceptanceReceipts, sessionMetadata, turnEffects } from '@dorkos/db';
import type { CanvasChannelDocEventsContext } from '@dorkos/shared/canvas-channel-schemas';
import {
  PrivateSessionMessageAcceptanceService,
  PrivateSessionMessageRefusalError,
  type PrivateSessionMessageSourceAdapter,
  type PrivateSessionMessageSourceRef,
} from '../../conversations/private-messages/acceptance.js';
import { choseFullAutonomy } from '../../core/turn-power/full-autonomy.js';
import { lastTurnLevelOf } from '../../core/turn-power/turn-levels.js';
import { launchPermissionLimit } from '../../session/launch/protected-launch.js';
import { getMessageQueueStore } from '../../session/message-queue-store.js';
import { adoptQueuedMessages } from '../../session/message-dispatcher.js';
import { getOrCreateProjector } from '../../session/session-state-projector.js';
import {
  PAGE_HOST_EXPIRED,
  PAGE_HOST_EXPIRY_MS,
} from '../../conversations/private-messages/protected-starts.js';
import { wireProtectedStarts } from '../../../startup/protected-starts.js';
import { TurnStartRefusedError } from '../turn-port.js';
import { failuresOf } from '../effects/worker.js';
import {
  AGENT,
  answered,
  chat,
  db,
  fromTheWeb,
  inner,
  launched,
  pass,
  record,
  releases,
  settle,
  useHandOverNow,
} from './hand-over-now.fixture.js';

useHandOverNow();

const EVENTS: CanvasChannelDocEventsContext = {
  documentId: 'doc-garden-plan',
  documentLabel: 'Garden plan',
  scope: 'session:garden',
  batchId: 'batch-1',
  routeId: 'route',
  grantId: 'grant-1',
  events: [
    {
      id: '8d1f3c2a-4b5e-4f6a-9b7c-1d2e3f4a5b6c',
      type: 'task.toggle',
      payload: { checked: true },
      docSeq: 1,
    },
  ],
};

/** What a case sets about a page's source, and what the source saw. */
interface PageSide {
  defer?: string;
  prepared: number;
  turnSeqs: number[];
  ended: { how: string; reason?: string }[];
}

/** A source of the given kind, over this world's chat; a page's answers as the real one does. */
function source(
  kind: PrivateSessionMessageSourceRef['kind'],
  sessionId: string,
  page: PageSide
): PrivateSessionMessageSourceAdapter {
  const isPage = kind === 'document_event_batch';
  return {
    kind,
    consume: (_tx, ref) => ({
      sourceKind: kind,
      sourceId: String(Object.values(ref).find((v) => typeof v === 'string' && v !== kind)),
      sourceGeneration: ref.sourceGeneration,
      sessionId,
      agentId: AGENT.id,
      originRuntime: inner.type,
      originAgentPath: AGENT.home,
      originAuthorityDigest: 'digest',
      queuePlaceholder: '[Document update: 1 action]',
    }),
    prepare: async (receipt) => {
      page.prepared += 1;
      return {
        sourceKind: receipt.sourceKind,
        sourceId: receipt.sourceId,
        sourceGeneration: receipt.sourceGeneration,
        content: '[Document update: 1 action]',
      };
    },
    revalidate: () => {
      if (page.defer) {
        const at = page.defer;
        page.defer = undefined;
        return { decision: 'defer', reason: 'route_turn_budget', nextEligibleAt: at };
      }
      return {
        content: '[Document update: 1 action]',
        ...(isPage ? { docEvents: EVENTS } : {}),
      };
    },
    ...(isPage
      ? {
          onTurnStarted: (_tx, _receipt, seq) => {
            if (seq < 1) {
              throw new PrivateSessionMessageRefusalError(
                'document_turn_correlation_changed',
                'This document update is no longer available.'
              );
            }
            page.turnSeqs.push(seq);
          },
          onOutcomeUnknown: (_tx, _receipt, reason) => {
            page.ended.push({ how: 'in_doubt', reason });
          },
          onCancelled: (_tx, _receipt, reason) => {
            page.ended.push({ how: 'cancelled', reason });
          },
        }
      : {}),
  };
}

const KINDS = [
  'document_event_batch',
  'connector_event',
  'connector_agent_request',
  'room_handoff_terminal',
] as const;

/** A ref of each kind; only its generation and own id matter to these sources. */
function refOf(kind: (typeof KINDS)[number], n: number): PrivateSessionMessageSourceRef {
  const id = `${kind}-${n}`;
  switch (kind) {
    case 'document_event_batch':
      return { kind, batchId: id, sourceGeneration: '1' };
    case 'connector_event':
      return { kind, inboxId: id, sourceGeneration: '1', leaseOwner: 'lease' } as never;
    case 'connector_agent_request':
      return { kind, requestId: id, sourceGeneration: '1', resumeToken: 'token' };
    default:
      return { kind, handoffId: id, sourceGeneration: '1' };
  }
}

/** One chat, every kind's source, wired through the port as startup wires them. */
function world(opts: { wire?: boolean; hostRunning?: boolean } = {}) {
  const sessionId = chat();
  const page: PageSide = { prepared: 0, turnSeqs: [], ended: [] };
  const acceptance = new PrivateSessionMessageAcceptanceService(
    db,
    getMessageQueueStore()!,
    KINDS.map((kind) => source(kind, sessionId, page)),
    'boot-1'
  );
  let host = opts.hostRunning ?? true;
  const wire = () =>
    wireProtectedStarts({
      db,
      acceptance,
      port: record.port,
      queue: getMessageQueueStore(),
      pageHostRunning: () => host,
    });
  const wired = opts.wire === false ? undefined : wire();
  let n = 0;
  const accept = (kind: (typeof KINDS)[number] = 'document_event_batch') =>
    acceptance.accept(refOf(kind, ++n)).receipt;
  const receipt = (id: string) =>
    db
      .select()
      .from(sessionMessageAcceptanceReceipts)
      .where(eq(sessionMessageAcceptanceReceipts.id, id))
      .get();
  return {
    sessionId,
    page,
    acceptance,
    accept,
    receipt,
    wire,
    wired,
    setHost: (running: boolean) => {
      host = running;
    },
  };
}

describe('the protected notification cap', () => {
  function declareDefault() {
    const capabilities = inner.getCapabilities();
    capabilities.permissionModes.default = 'default';
    inner.getCapabilities.mockReturnValue(capabilities);
  }

  it('preserves extra bounds and refuses an empty ceiling only on protected notifications', () => {
    declareDefault();
    const limit = { asks: 'always', reach: 'read' } as const;
    const notice = {
      origin: { kind: 'connector-event' },
      turnOptions: { protectedTurn: {} },
    } as const;
    expect(
      launchPermissionLimit({ ...notice, permissionCeiling: [limit] }, inner).permissionCeiling
    ).toEqual([limit, { asks: 'always', reach: 'edit' }]);
    expect(() => launchPermissionLimit({ ...notice, permissionCeiling: [] }, inner)).toThrow(
      'Empty current ceiling'
    );
    expect(launchPermissionLimit({ origin: notice.origin }, inner)).toEqual({});
    expect(
      launchPermissionLimit({ ...notice, origin: { kind: 'extension-message' } }, inner)
    ).toEqual({});
  });

  it.each(['bypassPermissions', 'plan'] as const)(
    'bounds only the notification turn of a chat saved at %s',
    async (mode) => {
      const { sessionId, accept, receipt } = world();
      declareDefault();
      const row = eq(sessionMetadata.sessionId, sessionId);
      db.update(sessionMetadata)
        .set({ permissionMode: mode, permissionModeByPerson: true })
        .where(row)
        .run();
      const saved = () => db.select().from(sessionMetadata).where(row).get()?.permissionMode;
      const full = mode === 'bypassPermissions';
      const received = accept('connector_event');
      await pass();

      expect(receipt(received.id)?.state).toBe('turn_started');
      expect(choseFullAutonomy(sessionId)).toBe(false);
      expect(inner.sendMessage.mock.calls[0]?.[2]).toMatchObject({
        carriedMarks: { outsider: true },
        unattended: true,
        permissionCeiling: { asks: 'always', reach: 'edit' },
      });
      expect(lastTurnLevelOf(sessionId)).toMatchObject({
        outsider: true,
        asks: 'always',
        reach: full ? 'edit' : 'read',
      });
      expect(saved()).toBe(mode);
      releases.shift()!();
      await settle();
      expect(receipt(received.id)?.settleOutcome).toBe('completed');

      expect(await record.handOver(fromTheWeb(sessionId, 'My next turn'))).toMatchObject({
        kind: 'handed',
      });
      expect(choseFullAutonomy(sessionId)).toBe(full);
      expect(lastTurnLevelOf(sessionId)?.reach).toBe(full ? 'everything' : 'read');
      expect(saved()).toBe(mode);
    }
  );
});

describe('a page’s run hands over through the real launch path', () => {
  it('its events reach the turn’s context, and it runs as the page with the outsider mark (F70, F80)', async () => {
    // Purpose: fails if a page's events are lost on the way to the turn, or its turn gets a
    // person's trust (the owner's send, a runtime hold, an approval waiting on a person).
    const w = world();
    const receipt = w.accept();
    const runId = receipt.queueMessageId;
    await pass();
    expect(answered).toEqual(['[Document update: 1 action]']);
    const opts = launched.at(-1)!;
    expect(opts).toMatchObject({
      unattended: true,
      clientId: `extension:${runId}`,
      carriedMarks: { outsider: true },
      countsTowardLaunchCap: true,
    });
    expect(opts.turnOptions?.protectedTurn?.docEvents).toEqual(EVENTS);
    const sent = inner.sendMessage.mock.calls.at(-1)?.[2];
    expect(sent?.additionalContext).toEqual(
      expect.arrayContaining([{ kind: 'doc_events', scope: 'per-turn', data: EVENTS }])
    );
    await settle();
    // The receipt is started with the run's own turn reference (ruling 3).
    expect(w.receipt(receipt.id)?.state).toBe('turn_started');
    expect(w.page.turnSeqs).toEqual([record.store.get(runId)!.runtimeTurnRef]);
    expect(w.page.turnSeqs[0]).toBeGreaterThan(0);
    releases.shift()!();
    await settle();
    expect(w.receipt(receipt.id)).toMatchObject({ state: 'settled', settleOutcome: 'completed' });
  });

  it('a runtime that reports no turn reference leaves the page in doubt with its own reason, and the run ends (F82)', async () => {
    const w = world();
    const receipt = w.accept();
    const runId = receipt.queueMessageId;
    const run = record.store.get(runId)!;
    const built = await record.port.build(run, { tier: 'owner' });
    expect(built.kind).toBe('turn');
    record.port.started({ ...run, status: 'started', runtimeTurnRef: 0 });
    await settle();
    expect(w.receipt(receipt.id)).toMatchObject({
      state: 'outcome_unknown',
      cancellationCode: 'document_turn_correlation_changed',
    });
    expect(w.page.ended).toEqual([
      { how: 'in_doubt', reason: 'document_turn_correlation_changed' },
    ]);
  });
});

describe('a page’s run waits for its delivery to run (source_deferred)', () => {
  it('waits while the delivery is stopped, and is handed over once, at once, when it starts (F72)', async () => {
    // Needs migration 231 (`source_deferred` in the record's CHECK).
    const w = world({ hostRunning: false });
    const receipt = w.accept();
    const runId = receipt.queueMessageId;
    await pass();
    expect(record.store.get(runId)).toMatchObject({
      status: 'queued',
      waitReason: 'source_deferred',
    });
    expect(w.receipt(receipt.id)?.state).toBe('accepted');
    expect(w.page.prepared).toBe(0);
    // A still clock: only the start's wake can hand it over now.
    w.setHost(true);
    expect(w.wired!.pageHostStarted()).toBe(1);
    for (let i = 0; i < 10; i += 1) await pass();
    expect(answered).toHaveLength(1);
    expect(w.page.prepared).toBe(1);
    releases.shift()?.();
    await settle();
  });

  it('a delivery that never starts ends the run by its expiry, and the page says why (F72)', async () => {
    const w = world({ hostRunning: false });
    const receipt = w.accept();
    db.update(sessionMessageAcceptanceReceipts)
      .set({ acceptedAt: new Date(Date.now() - PAGE_HOST_EXPIRY_MS - 1).toISOString() })
      .where(eq(sessionMessageAcceptanceReceipts.id, receipt.id))
      .run();
    await pass();
    expect(record.store.get(receipt.queueMessageId)).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: PAGE_HOST_EXPIRED },
    });
    expect(w.receipt(receipt.id)).toMatchObject({
      state: 'cancelled',
      cancellationCode: PAGE_HOST_EXPIRED,
    });
    expect(w.page.ended).toEqual([{ how: 'cancelled', reason: PAGE_HOST_EXPIRED }]);
    expect(answered).toEqual([]);
  });

  it('a budget deferral waits its time, counts no attempts, and is built once over ten still passes (F71)', async () => {
    // Needs migration 231 (`source_deferred` in the record's CHECK).
    const w = world();
    w.page.defer = new Date(Date.now() + 60 * 60_000).toISOString();
    const receipt = w.accept();
    const runId = receipt.queueMessageId;
    for (let i = 0; i < 10; i += 1) await pass();
    expect(record.store.get(runId)).toMatchObject({
      status: 'queued',
      waitReason: 'source_deferred',
    });
    expect(w.page.prepared).toBe(1);
    expect(failuresOf(record.effects.openStartOf(runId)!)).toBe(0);
    expect(answered).toEqual([]);
  });
});

describe('only the server carries a page’s events', () => {
  it('a caller’s start that carries docEvents is refused before anything is saved (F81)', () => {
    // Purpose: fails if a caller could put its own page events into a turn's context.
    const sessionId = chat();
    expect(() =>
      record.port.start({ ...fromTheWeb(sessionId, 'hello'), docEvents: EVENTS })
    ).toThrow(TurnStartRefusedError);
    expect(record.port.list(sessionId)).toEqual([]);
  });
});

describe('the upgrade, for each of the four kinds (t1m ruling 1)', () => {
  it('moves each queued receipt to a protected run whose old run ends removed, telling nobody (F79)', () => {
    const w = world({ wire: false });
    const queue = getMessageQueueStore()!;
    const legacy = KINDS.map((kind) => w.accept(kind));
    const oldRuns = legacy.map((r) => record.port.runOfQueueRow(r.queueMessageId)!.id);
    const effectsBefore = db.select().from(turnEffects).all().length;

    w.wire();

    for (const [i, before] of legacy.entries()) {
      const after = w.receipt(before.id)!;
      expect(after.state).toBe('accepted');
      expect(queue.get(before.queueMessageId)).toBeUndefined();
      expect(record.store.get(after.queueMessageId)).toMatchObject({ status: 'queued' });
      expect(record.store.get(oldRuns[i]!)).toMatchObject({
        status: 'cancelled',
        endingDetail: { cancelledBecause: 'removed' },
      });
    }
    // Only the four new starts: no notice, room line or follow-up for the old runs.
    const added = db.select().from(turnEffects).all().slice(effectsBefore);
    expect(added.map((effect) => effect.kind)).toEqual(KINDS.map(() => 'start_turn'));
    // A second boot changes nothing.
    const snapshot = db.select().from(sessionMessageAcceptanceReceipts).all();
    w.wire();
    expect(db.select().from(sessionMessageAcceptanceReceipts).all()).toEqual(snapshot);
    expect(db.select().from(turnEffects).all()).toHaveLength(effectsBefore + KINDS.length);
  });

  it('a throw while saving the second of two leaves the first fully moved and the second untouched (F79)', () => {
    const w = world({ wire: false });
    const queue = getMessageQueueStore()!;
    const first = w.accept();
    const second = w.accept('room_handoff_terminal');
    let saves = 0;
    const startProtected = record.port.startProtected.bind(record.port);
    record.port.startProtected = (input) => {
      saves += 1;
      if (saves === 2) throw new Error('the run store refused');
      return startProtected(input);
    };
    w.wire();
    expect(w.receipt(first.id)!.queueMessageId).not.toBe(first.queueMessageId);
    expect(queue.get(first.queueMessageId)).toBeUndefined();
    expect(w.receipt(second.id)).toMatchObject({
      state: 'accepted',
      queueMessageId: second.queueMessageId,
    });
    expect(queue.get(second.queueMessageId)).toBeDefined();
    expect(record.port.runOfQueueRow(second.queueMessageId)?.status).toBe('queued');
  });

  it('the row an upgrade that threw left is never adopted, and the next boot moves it (F85)', async () => {
    // Purpose: fails if generic recovery sends a protected source's placeholder as an ordinary turn.
    const w = world({ wire: false });
    const queue = getMessageQueueStore()!;
    w.accept();
    const left = w.accept('room_handoff_terminal');
    const startProtected = record.port.startProtected.bind(record.port);
    let saves = 0;
    record.port.startProtected = (input) => {
      saves += 1;
      if (saves === 2) throw new Error('the run store refused');
      return startProtected(input);
    };
    w.wire();
    record.port.startProtected = startProtected;
    const recover = { projector: getOrCreateProjector(w.sessionId, AGENT.home), runtime: inner };
    expect(adoptQueuedMessages({ sessionId: w.sessionId, ...recover })).toBe(0);
    expect(adoptQueuedMessages({ sessionId: w.sessionId, ...recover, onlyFromChats: true })).toBe(
      0
    );
    await settle();
    expect(inner.sendMessage).not.toHaveBeenCalled();
    expect(queue.get(left.queueMessageId)).toBeDefined();
    expect(w.receipt(left.id)).toMatchObject({ state: 'accepted', dispatchAttemptId: null });
    // The next boot's upgrade moves it to a protected run, and its row goes.
    w.wire();
    expect(queue.get(left.queueMessageId)).toBeUndefined();
    const moved = w.receipt(left.id)!;
    expect(moved.state).toBe('accepted');
    expect(record.store.get(moved.queueMessageId)).toMatchObject({ status: 'queued' });
  });
});
