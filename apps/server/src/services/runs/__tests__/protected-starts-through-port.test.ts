/**
 * T11b (DOR-5500, spec `turns-survive-restarts` §4.7, "A protected source's
 * start through the port"): a protected source's run is saved with its receipt
 * and handed over by the worker, its claim made on the space side at
 * hand-over, and its receipt ends with its run.
 *
 * Over the real launch path, dispatcher, SQLite queue and run record (the
 * hand-over-now world); only the runtime underneath and the source's own
 * authority are doubles. A room hand-off's ending stands for the three sources
 * whose claim only reads.
 */
import { describe, expect, it } from 'vitest';
import { eq, sessionMessageAcceptanceReceipts } from '@dorkos/db';
import {
  PrivateSessionMessageAcceptanceService,
  PrivateSessionMessageRefusalError,
  type PrivateSessionMessageSourceAdapter,
} from '../../conversations/private-messages/acceptance.js';
import { getMessageQueueStore } from '../../session/message-queue-store.js';
import { turnFacts } from '../../session/turn-port/facts.js';
import { wireProtectedStarts } from '../../../startup/protected-starts.js';
import { TurnStartRefusedError } from '../turn-port.js';
import { decideRestart } from '../recovery/decide-restart.js';
import { getRunRecord, installRunRecord, uninstallRunRecord } from '../index.js';
import type { HandOverResult } from '../../session/turn-port/index.js';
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

/** The source's own authority, as a case sets it. */
interface Authority {
  content: string;
  allowed: boolean;
  /** The source's store cannot be reached at the claim: a throw that proves no authority lost. */
  unreachable?: boolean;
}

/** A room hand-off's ending, over a source whose authority the case controls. */
function handoffSource(
  sessionId: string,
  authority: Authority
): PrivateSessionMessageSourceAdapter {
  return {
    kind: 'room_handoff_terminal',
    consume: (_tx, ref) => ({
      sourceKind: 'room_handoff_terminal',
      sourceId: (ref as { handoffId: string }).handoffId,
      sourceGeneration: ref.sourceGeneration,
      sessionId,
      agentId: AGENT.id,
      originRuntime: inner.type,
      originAgentPath: AGENT.home,
      originAuthorityDigest: 'digest',
      queuePlaceholder: '[Room handoff update]',
    }),
    prepare: async (receipt) => ({
      sourceKind: receipt.sourceKind,
      sourceId: receipt.sourceId,
      sourceGeneration: receipt.sourceGeneration,
      content: authority.content,
    }),
    revalidate: () => {
      if (authority.unreachable) throw new Error('the source store is busy');
      return authority.allowed
        ? { content: authority.content, roomHandoffCarry: { externalAuthor: false } }
        : { decision: 'refuse', code: 'handoff_scope_changed', message: 'The hand-off moved.' };
    },
    isPreclaimRefusal: (error) =>
      error instanceof PrivateSessionMessageRefusalError && error.code === 'handoff_scope_changed',
  };
}

/** One chat, its acceptance service wired through the port as startup wires it. */
function world(opts: { wire?: boolean } = {}) {
  const sessionId = chat();
  const authority: Authority = {
    content: 'The hand-off ended: the draft was sent.',
    allowed: true,
  };
  const service = (boot: string) =>
    new PrivateSessionMessageAcceptanceService(
      db,
      getMessageQueueStore()!,
      [handoffSource(sessionId, authority)],
      boot
    );
  const acceptance = service('boot-1');
  if (opts.wire !== false) {
    wireProtectedStarts({ db, acceptance, port: record.port, queue: getMessageQueueStore() });
  }
  let n = 0;
  const accept = () =>
    acceptance.accept({
      kind: 'room_handoff_terminal',
      handoffId: `h-${++n}`,
      sourceGeneration: '1',
    });
  const receipt = (id: string) =>
    db
      .select()
      .from(sessionMessageAcceptanceReceipts)
      .where(eq(sessionMessageAcceptanceReceipts.id, id))
      .get();
  return { sessionId, authority, acceptance, accept, receipt, nextBoot: () => service('boot-2') };
}

describe('a protected source starts through the port', () => {
  it('saves its run and start with its receipt, and no queue row', () => {
    // Purpose: fails if a protected source's words wait as a queue row, or its run is not saved with it.
    const w = world();
    const { receipt } = w.accept();
    const run = record.port.get(receipt.queueMessageId);
    expect(run).toMatchObject({
      status: 'queued',
      origin: { kind: 'resume' },
      sourceRef: `private-receipt:${receipt.id}`,
    });
    expect(record.effects.openStartOf(run!.id)).toBeDefined();
    expect(getMessageQueueStore()!.list(w.sessionId)).toEqual([]);
    expect(receipt.state).toBe('accepted');
  });

  it('a failed run write fails the acceptance, and the source is not used', () => {
    const w = world();
    w.acceptance.protectedSave = () => {
      throw new Error('the run store refused');
    };
    expect(() => w.accept()).toThrow('the run store refused');
    expect(db.select().from(sessionMessageAcceptanceReceipts).all()).toEqual([]);
  });

  it('claims at hand-over, hands the words over inline, and settles its receipt with its run', async () => {
    // Purpose: fails if the claim is not made at hand-over, or the receipt outlives its run.
    const w = world();
    const { receipt } = w.accept();
    await pass();
    expect(answered).toEqual([w.authority.content]);
    const opts = launched.at(-1)!;
    expect(opts.request.content).toBe(w.authority.content);
    // Trust parity (F33's form): unattended, its own lock identity, a protected turn, a slot.
    expect(opts).toMatchObject({
      unattended: true,
      clientId: `turn-port:${receipt.queueMessageId}`,
      countsTowardLaunchCap: true,
    });
    expect(opts.turnOptions?.protectedTurn?.handoffCarry).toEqual({ externalAuthor: false });
    await settle();
    expect(w.receipt(receipt.id)?.state).toBe('turn_started');
    releases.shift()!();
    await settle();
    expect(record.port.get(receipt.queueMessageId)?.status).toBe('ended');
    expect(w.receipt(receipt.id)).toMatchObject({ state: 'settled', settleOutcome: 'completed' });
  });

  it('a claim its source refuses cancels the receipt and the run together, and starts nothing', async () => {
    const w = world();
    w.authority.allowed = false;
    const { receipt } = w.accept();
    await pass();
    expect(answered).toEqual([]);
    expect(w.receipt(receipt.id)).toMatchObject({
      state: 'cancelled',
      cancellationCode: 'handoff_scope_changed',
    });
    expect(record.port.get(receipt.queueMessageId)).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: 'handoff_scope_changed' },
    });
  });

  it('a source it cannot reach at the claim keeps the receipt, and the run is claimed once later', async () => {
    // Purpose: fails if a claim that proves no authority lost uses the message up or cancels it.
    const w = world();
    w.authority.unreachable = true;
    const { receipt } = w.accept();
    await pass();
    expect(answered).toEqual([]);
    expect(w.receipt(receipt.id)).toMatchObject({ state: 'accepted', dispatchAttemptId: null });
    expect(record.port.get(receipt.queueMessageId)?.status).toBe('queued');
    w.authority.unreachable = false;
    const run = getRunRecord()!;
    run.starts.reopen(run.store.get(receipt.queueMessageId)!, 0);
    await pass();
    await pass();
    expect(answered).toEqual([w.authority.content]);
    expect(w.receipt(receipt.id)?.state).toBe('turn_started');
  });

  it('a busy chat holds the run before any claim, and it runs once the chat is free', async () => {
    // Purpose: fails if a protected start's claim is made while its chat is busy.
    const w = world();
    const first = w.accept().receipt;
    await pass();
    const second = w.accept().receipt;
    await pass();
    expect(record.port.get(second.queueMessageId)).toMatchObject({
      status: 'queued',
      waitReason: 'chat_busy',
    });
    expect(w.receipt(second.id)?.state).toBe('accepted');
    releases.shift()!();
    await settle();
    expect(w.receipt(first.id)?.state).toBe('settled');
    await pass();
    expect(answered).toHaveLength(2);
    expect(w.receipt(second.id)?.state).toBe('turn_started');
  });
});

describe('a claim is given back only on the computer’s own word', () => {
  /** A claimed run whose launch began (`starting`). */
  async function claimedAndStarting() {
    const w = world();
    const { receipt } = w.accept();
    const runId = receipt.queueMessageId;
    const run = record.port.get(runId)!;
    const built = await record.port.build(run, { tier: 'owner' });
    expect(built.kind).toBe('turn');
    expect(w.receipt(receipt.id)?.state).toBe('dispatching');
    expect(record.port.claimed(record.port.get(runId)!)).toBe(true);
    expect(turnFacts()!.dispatcher.launchBegins(runId)).toEqual({ kind: 'starting' });
    return { w, receipt, runId };
  }

  it('a hand-back before the line gives the claim back, and the next hand-over checks again', async () => {
    const { w, receipt, runId } = await claimedAndStarting();
    turnFacts()!.dispatcher.handBack(runId);
    expect(record.port.get(runId)?.status).toBe('queued');
    expect(w.receipt(receipt.id)).toMatchObject({ state: 'accepted', dispatchAttemptId: null });
    // A source changed in between is refused at the new claim (due now: the backoff is not
    // what this case reads).
    w.authority.allowed = false;
    record.starts.reopen(record.store.get(runId)!, 0);
    await pass();
    expect(answered).toEqual([]);
    expect(w.receipt(receipt.id)?.state).toBe('cancelled');
  });

  it('a move back in line with no cause (its owner gone) ends the run and receipt outcome_unknown', async () => {
    // Purpose: fails if a lease that ran out gives a claim back or puts a claimed run back in line.
    const { w, receipt, runId } = await claimedAndStarting();
    record.store.move(record.store.get(runId)!, 'queued', { ownerEpoch: null, leaseUntil: null });
    expect(record.port.get(runId)).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: 'outcome_unknown' },
    });
    expect(w.receipt(receipt.id)?.state).toBe('outcome_unknown');
  });

  it('a door refusal for a chat bound to another runtime cancels the receipt as dispatch_binding_changed', async () => {
    const { w, receipt, runId } = await claimedAndStarting();
    turnFacts()!.dispatcher.cancel(runId, 'runtime_mismatch');
    expect(w.receipt(receipt.id)).toMatchObject({
      state: 'cancelled',
      cancellationCode: 'dispatch_binding_changed',
    });
  });
});

describe('only the server marks a start protected', () => {
  it('a caller’s start that carries protectedWords is refused before anything is saved', () => {
    // Purpose: fails if a caller could keep its words off turn_start or out of the owner's own send.
    const sessionId = chat();
    expect(() =>
      record.port.start({ ...fromTheWeb(sessionId, 'hello'), protectedWords: true })
    ).toThrow(TurnStartRefusedError);
    expect(record.port.list(sessionId)).toEqual([]);
  });
});

describe('the upgrade', () => {
  it('a receipt an earlier version queued gets a protected run; one whose row is gone is cancelled', () => {
    const w = world({ wire: false });
    const legacy = w.accept().receipt;
    const gone = w.accept().receipt;
    const queue = getMessageQueueStore()!;
    expect(queue.get(legacy.queueMessageId)).toBeDefined();
    queue.remove(gone.queueMessageId);

    wireProtectedStarts({ db, acceptance: w.acceptance, port: record.port, queue });

    const upgraded = w.receipt(legacy.id)!;
    expect(upgraded.state).toBe('accepted');
    expect(queue.get(legacy.queueMessageId)).toBeUndefined();
    expect(record.port.get(upgraded.queueMessageId)).toMatchObject({
      status: 'queued',
      sourceRef: `private-receipt:${legacy.id}`,
    });
    expect(record.effects.openStartOf(upgraded.queueMessageId)).toBeDefined();
    expect(w.receipt(gone.id)).toMatchObject({
      state: 'cancelled',
      cancellationCode: 'accepted_queue_missing',
    });
  });
});

describe('after a claim, the computer face’s answer decides the claim', () => {
  /**
   * The run record again over this case's store, with a computer face that
   * answers as the case says; the acceptance service wired through its port.
   */
  function withComputer(handOver: () => Promise<HandOverResult>) {
    uninstallRunRecord();
    installRunRecord(db, {
      epoch: '01BOOTEPOCHPROTECTED000000',
      computer: () =>
        ({
          holds: () => false,
          withdraw: () => true,
          removeQueued: () => false,
          stop: async () => undefined,
          start: async () => (await handOver()).answer,
          handOver,
        }) as never,
      admission: { admission: { pausedAgent: () => undefined, machineFull: () => false } },
    });
    const port = getRunRecord()!.port;
    const w = world({ wire: false });
    wireProtectedStarts({ db, acceptance: w.acceptance, port, queue: getMessageQueueStore() });
    return { w, run: getRunRecord()! };
  }

  it('a paused agent gives the claim back and the run waits paused', async () => {
    // Purpose: fails if a pause at the door uses a protected message up.
    const { w, run } = withComputer(async () => ({ answer: { refused: 'agent_paused' } }));
    const { receipt } = w.accept();
    await run.worker.runOnce();
    await settle();
    expect(run.port.get(receipt.queueMessageId)).toMatchObject({
      status: 'queued',
      waitReason: 'paused',
    });
    expect(w.receipt(receipt.id)).toMatchObject({ state: 'accepted', dispatchAttemptId: null });
  });

  it('a full machine gives the claim back and the run waits machine_full', async () => {
    const { w, run } = withComputer(async () => ({
      answer: { refused: 'chat_busy' },
      capFull: true,
    }));
    const { receipt } = w.accept();
    await run.worker.runOnce();
    await settle();
    expect(run.port.get(receipt.queueMessageId)?.waitReason).toBe('machine_full');
    expect(w.receipt(receipt.id)?.state).toBe('accepted');
  });

  it('a hand-over that throws after its claim is never built again, and ends outcome_unknown', async () => {
    // Purpose: fails if a claimed start whose answer was lost is claimed or run a second time.
    let calls = 0;
    const { w, run } = withComputer(async () => {
      calls += 1;
      throw new Error('the computer went away');
    });
    const { receipt } = w.accept();
    // The claim stands after the throw; the next pass finds it claimed and not held.
    await run.worker.runOnce();
    await settle();
    await run.worker.runOnce();
    await settle();
    expect(calls).toBe(1);
    expect(run.port.get(receipt.queueMessageId)).toMatchObject({
      status: 'cancelled',
      endingDetail: { cancelledBecause: 'outcome_unknown' },
    });
    expect(w.receipt(receipt.id)?.state).toBe('outcome_unknown');
  });
});

describe('a protected turn a dead process cut', () => {
  it('a gone boot’s turn ends outcome_unknown with its receipt, and recovery never carries it on', async () => {
    // Purpose: fails if a protected turn cut by a restart is settled, or continued after it (property 6, §7.3).
    const w = world();
    const { receipt } = w.accept();
    await pass();
    await settle();
    expect(w.receipt(receipt.id)?.state).toBe('turn_started');
    const runId = receipt.queueMessageId;
    record.store.annotate(runId, { ownerEpoch: 'a-gone-boot' });
    record.store.endTurn(record.store.get(runId)!, 'process_died');
    const ended = record.store.get(runId)!;
    expect(ended.endingDetail.outcomeUnknown).toBe(true);
    expect(w.receipt(receipt.id)?.state).toBe('turn_started');
    // The next boot's pass quarantines the receipt, as it did on the queue path.
    w.nextBoot().recoverUnobservedAttempts();
    expect(w.receipt(receipt.id)?.state).toBe('outcome_unknown');
    expect(
      decideRestart(ended, {
        epoch: record.store.epoch,
        now: Date.now(),
        continues: () => true,
        continuationsInChain: () => 0,
        settledElsewhere: () => false,
      })
    ).toBe('quiet');
    releases.shift()?.();
    await settle();
  });

  it('this boot’s own turn that died settles its receipt failed, as before', async () => {
    // Purpose: fails if an in-process death is mistaken for a restart and left in doubt.
    const w = world();
    const { receipt } = w.accept();
    await pass();
    await settle();
    const runId = receipt.queueMessageId;
    record.store.endTurn(record.store.get(runId)!, 'process_died');
    expect(record.store.get(runId)!.endingDetail.outcomeUnknown).toBeUndefined();
    expect(w.receipt(receipt.id)).toMatchObject({ state: 'settled', settleOutcome: 'failed' });
    releases.shift()?.();
    await settle();
  });
});

describe('a protected turn settles its receipt as the dispatcher did', () => {
  it.each([
    ['completed', 'completed'],
    ['stopped', 'completed'],
    ['limited', 'completed'],
    ['refused', 'failed'],
    ['failed', 'failed'],
  ] as const)('a turn ending %s settles its receipt %s', async (ending, outcome) => {
    // Purpose: fails if a stop or a usage limit counts as the source's work failing (F68).
    const w = world();
    const { receipt } = w.accept();
    await pass();
    await settle();
    record.store.endTurn(record.store.get(receipt.queueMessageId)!, ending);
    expect(w.receipt(receipt.id)).toMatchObject({ state: 'settled', settleOutcome: outcome });
    releases.shift()?.();
    await settle();
  });
});
