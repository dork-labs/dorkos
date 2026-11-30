/**
 * T6e (DOR-5511, spec `turns-survive-restarts` §3.9): a move to another
 * account and an account's automatic resume start through the turn port.
 *
 * Over the real launch path, dispatcher, SQLite queue and run record (the
 * hand-over-now world); only the runtime underneath is a double. The parity
 * cases hold the trust the direct calls gave these turns: what the launch
 * path is handed carries their ceiling, `unattended`, the hold and identity.
 */
import { describe, expect, it, vi } from 'vitest';
import { ACCOUNT_RESUME_PROMPT } from '@dorkos/shared/account-usage';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import {
  startCarriedTurn,
  type CarriedTurn,
  type MoveReservation,
} from '../../session/fleet/carry-over-launch.js';
import { ACCOUNT_RESUME_SOURCE, sendResume } from '../../session/fleet/resume-launch.js';
import {
  installResumeService,
  resumeMarks,
  resumeWords,
} from '../../session/fleet/resume-service.js';
import { writePlan } from '../../session/fleet/limit-plans.js';
import {
  SessionLimitStore,
  setSessionLimitStore,
  type StoredSessionLimit,
} from '../../session/fleet/session-limit-store.js';
import { isAgentLaunchCapFull } from '../../session/turn-port/index.js';
import { getRunRecord, installRunRecord } from '../index.js';
import {
  AGENT,
  answered,
  chat,
  clock,
  computer,
  db,
  fillMachine,
  freeMachine,
  inner,
  installRecord,
  launched,
  pass,
  record,
  releases,
  useHandOverNow,
} from './hand-over-now.fixture.js';

useHandOverNow();

/** The move's first message, as a carry-over builds it. */
const PROMPT = 'Continue the work from the previous session. The background says where it stopped.';

/** A reservation double: what a move's reservation is told. */
function reservation(): MoveReservation & { settled: number; rekeyed: string[] } {
  const r = {
    settled: 0,
    rekeyed: [] as string[],
    settle: () => {
      r.settled += 1;
    },
    rekey: (id: string) => {
      r.rekeyed.push(id);
    },
    cancel: () => undefined,
  };
  return r;
}

/** A move to another account, into a new chat in the agent's home. */
function move(extra: Partial<CarriedTurn> = {}): CarriedTurn {
  return {
    newId: crypto.randomUUID(),
    byPerson: false,
    prompt: PROMPT,
    seedContext: 'Where it stopped: the tests were half fixed.',
    cwd: AGENT.home,
    runtime: inner.type,
    agent: { id: AGENT.id, path: AGENT.home },
    reservation: null,
    launch: {
      meshCore: undefined,
      roomSessionPlace: undefined,
      turns: { handOver: (input) => record.handOver(input), port: () => record.port },
    },
    ...extra,
  };
}

describe('a move to another account through the port (§3.9)', () => {
  it('the automatic move at a full machine does not wait: no new chat, its run cancelled', async () => {
    // Purpose: fails if an automatic move waits for a slot, where the person must decide instead.
    fillMachine();
    const turn = move();
    await expect(startCarriedTurn(turn)).rejects.toMatchObject({ code: 'NOT_STARTED' });
    expect(record.store.listForChat(turn.newId)).toEqual([
      expect.objectContaining({ status: 'cancelled' }),
    ]);
    expect(launched).toEqual([]);
  });

  it('the automatic move for a paused agent does not wait either', async () => {
    installRunRecord(db, {
      epoch: '01BOOTEPXCHPAVSEDMXVE00000',
      now: () => clock,
      computer: () => computer,
      agentHome: () => (id) => (id === AGENT.id ? AGENT.home : undefined),
      admission: {
        admission: {
          pausedAgent: () => ({ name: 'relay-scout' }),
          machineFull: isAgentLaunchCapFull,
        },
      },
    });
    const paused = getRunRecord()!;
    const turn = move({
      launch: {
        meshCore: undefined,
        roomSessionPlace: undefined,
        turns: { handOver: (input) => paused.handOver(input), port: () => paused.port },
      },
    });
    await expect(startCarriedTurn(turn)).rejects.toMatchObject({ code: 'NOT_STARTED' });
    expect(paused.store.listForChat(turn.newId)).toEqual([
      expect.objectContaining({ status: 'cancelled' }),
    ]);
    expect(launched).toEqual([]);
  });

  it('a person’s move at a full machine starts: a person’s own start takes no slot', async () => {
    // Purpose: fails if a move a person asked for is held for load, or counted toward the cap.
    fillMachine();
    const turn = move({ byPerson: true, permissionCeiling: 'runtime-default' });
    expect(await startCarriedTurn(turn)).toBe(turn.newId);
    await vi.waitFor(() => expect(answered).toEqual([PROMPT]));
    expect(launched[0]).toMatchObject({
      origin: { kind: 'account-handoff' },
      clientId: 'account-handoff',
      countsTowardLaunchCap: false,
      permissionCeiling: 'runtime-default',
      request: { seedContext: 'Where it stopped: the tests were half fixed.', cwd: AGENT.home },
    });
    expect(launched[0]).not.toHaveProperty('unattended');
  });

  it('the automatic move keeps its trust: unattended, counted, held, under its own identity', async () => {
    // Purpose: fails if the port drops a ceiling, `unattended` or the identity the direct call gave.
    const held = reservation();
    const turn = move({ permissionCeiling: 'runtime-default', reservation: held });
    expect(await startCarriedTurn(turn)).toBe(turn.newId);
    await vi.waitFor(() => expect(answered).toEqual([PROMPT]));
    expect(launched[0]).toMatchObject({
      origin: { kind: 'account-handoff' },
      clientId: 'account-handoff',
      unattended: true,
      countsTowardLaunchCap: true,
      permissionCeiling: 'runtime-default',
    });
    // The reservation settles when the run ends, through the port's watch.
    expect(held.settled).toBe(0);
    releases.shift()!();
    await vi.waitFor(() => expect(held.settled).toBe(1));
  });
});

/** The reset a chat's plan waits for. */
const RESETS = '2026-11-30T09:00:00.000Z';
const SINCE = '2026-11-29T09:00:00.000Z';

/** A chat whose plan waits for its account's reset, confirmed, with the resume asked for. */
function waitingChat(): StoredSessionLimit {
  const id = chat();
  const store = new SessionLimitStore(db, () => new Date());
  setSessionLimitStore(store);
  store.upsert({
    sessionId: id,
    limit: {
      accountId: 'main',
      window: 'seven_day',
      resetsAt: RESETS,
      since: SINCE,
      plan: {
        mode: 'waiting',
        resumeAt: RESETS,
        autoResume: true,
        carryOver: false,
        resetConfirmedAt: RESETS,
      },
      scope: 'account',
      state: 'reset-ready',
    },
    scope: 'account',
    accountPath: '/accounts/main',
    cwd: AGENT.home,
  });
  return store.get(id)!;
}

/** Save the chat's resume through the port. */
function resume(stored: StoredSessionLimit): Promise<boolean> {
  return sendResume({
    stored,
    previous: null,
    hold: {},
    marks: resumeMarks,
    cwd: AGENT.home,
    port: record.port,
    launch: { meshCore: undefined, roomSessionPlace: undefined },
  });
}

describe('an account’s resume through the port (§3.9)', () => {
  it('at a full machine it waits, then starts by itself when a slot frees', async () => {
    // Purpose: fails if a resume is refused or retried on a timer instead of waiting as a run.
    record.port.registerSource(ACCOUNT_RESUME_SOURCE, resumeWords);
    const stored = waitingChat();
    fillMachine();
    expect(await resume(stored)).toBe(true);
    expect(runtimeRegistry.getLastAutoResumeFor(stored.sessionId)).toBe(RESETS);
    expect(record.view(stored.sessionId)).toEqual([
      expect.objectContaining({ status: 'queued', waitReason: 'machine_full' }),
    ]);
    expect(launched).toEqual([]);

    await freeMachine();
    await vi.waitFor(() => expect(answered).toEqual([ACCOUNT_RESUME_PROMPT]));
    expect(launched[0]).toMatchObject({
      origin: { kind: 'account-resume' },
      clientId: 'account-resume',
      unattended: true,
      countsTowardLaunchCap: true,
    });
  });

  /**
   * The resume service as startup installs it, over this record's port, and a
   * waiting chat's resume saved at a full machine (the service's own send gates
   * on a Claude Code limit; what this proves is its listeners).
   */
  async function resumeWaitingUnderTheService(): Promise<{
    stored: StoredSessionLimit;
    stop: () => void;
  }> {
    const stop = installResumeService({
      launchDeps: () => ({ meshCore: undefined, roomSessionPlace: undefined }),
      port: () => record.port,
    });
    const stored = waitingChat();
    fillMachine();
    expect(await resume(stored)).toBe(true);
    return { stored, stop };
  }

  /** The chat's resume run never ran, and its reset is marked as not resumed. */
  function neverRan(stored: StoredSessionLimit, prompt = ACCOUNT_RESUME_PROMPT): void {
    const runs = record.store.listForChat(stored.sessionId);
    const resumeRun = runs.find((run) => run.origin?.kind === 'account-resume');
    expect(resumeRun).toMatchObject({ status: 'cancelled' });
    expect(answered).not.toContain(prompt);
    expect(runtimeRegistry.getLastAutoResumeFor(stored.sessionId)).toBeNull();
  }

  it('a plan written past the wait takes the resume back before it starts (the service’s listener)', async () => {
    // Purpose: fails if a resume outlives its plan in this process, or its reset's mark stays set.
    const { stored, stop } = await resumeWaitingUnderTheService();
    try {
      // The person's own continue ends the wait before the slot frees.
      await writePlan(stored, { mode: 'ask' });
      await freeMachine();
      neverRan(stored);
    } finally {
      stop();
    }
  });

  it('the person’s own turn in the chat takes the resume back before it starts', async () => {
    // Purpose: fails if the streaming listener stops taking a waiting resume back.
    const { stored, stop } = await resumeWaitingUnderTheService();
    try {
      // A person's own message goes straight in, full machine or not, and streams.
      expect(
        await record.handOver({
          sessionId: stored.sessionId,
          content: 'never mind, I am here',
          origin: { kind: 'interactive' },
          tier: 'owner',
          cwd: AGENT.home,
        })
      ).toMatchObject({ kind: 'handed' });
      await vi.waitFor(() => expect(answered).toEqual(['never mind, I am here']));
      await freeMachine();
      neverRan(stored);
    } finally {
      stop();
    }
  });

  it('after a boot, a plan that stopped in this process cancels the resume by its source', async () => {
    // Purpose: fails if a waiting resume a restart left runs once its plan no longer waits.
    const { stored, stop } = await resumeWaitingUnderTheService();
    stop();
    // The next process: no copy of the words, and no run the service remembers.
    installRecord();
    const restarted = installResumeService({
      launchDeps: () => ({ meshCore: undefined, roomSessionPlace: undefined }),
      port: () => record.port,
    });
    try {
      await writePlan(new SessionLimitStore(db, () => new Date()).get(stored.sessionId)!, {
        mode: 'ask',
      });
      expect(record.store.listForChat(stored.sessionId)).toEqual([
        expect.objectContaining({ status: 'queued' }),
      ]);
      await freeMachine();
      neverRan(stored);
    } finally {
      restarted();
    }
  });

  it('a resume taken back rolls its mark back', async () => {
    record.port.registerSource(ACCOUNT_RESUME_SOURCE, resumeWords);
    const stored = waitingChat();
    fillMachine();
    await resume(stored);
    const [run] = record.store.listForChat(stored.sessionId);
    expect(record.port.withdraw(run!.id, 'plan_stopped_waiting')).toBe(true);
    expect(runtimeRegistry.getLastAutoResumeFor(stored.sessionId)).toBeNull();
  });

  it('a resume refused at the door rolls its mark back', async () => {
    record.port.registerSource(ACCOUNT_RESUME_SOURCE, resumeWords);
    const stored = waitingChat();
    // A chat the launch path refuses at its door: its place rule, for a placer elsewhere.
    const refused = crypto.randomUUID();
    runtimeRegistry.markAutoResumed(refused, RESETS);
    const ref = `${ACCOUNT_RESUME_SOURCE}:${refused}:${RESETS}`;
    record.port.start({
      sessionId: refused,
      agentId: AGENT.id,
      cwd: AGENT.home,
      content: ACCOUNT_RESUME_PROMPT,
      origin: { kind: 'account-resume' },
      tier: 'owner',
      launcher: { kind: 'agent', agentPath: '/elsewhere' },
      unattended: true,
      sourceRef: ref,
      startKey: ref,
    });
    await pass();
    expect(record.store.listForChat(refused)).toEqual([
      expect.objectContaining({ status: 'cancelled' }),
    ]);
    expect(runtimeRegistry.getLastAutoResumeFor(refused)).toBeNull();
    expect(stored.sessionId).not.toBe(refused);
  });

  it('a resume whose start throws saves nothing and keeps the earlier mark', async () => {
    record.port.registerSource(ACCOUNT_RESUME_SOURCE, resumeWords);
    const stored = waitingChat();
    const sent = await sendResume({
      stored,
      previous: 'an-earlier-reset',
      hold: {},
      marks: resumeMarks,
      cwd: AGENT.home,
      port: {
        start: () => {
          throw new Error('database is locked');
        },
        withdraw: () => false,
        registerSource: () => () => undefined,
      },
      launch: { meshCore: undefined, roomSessionPlace: undefined },
    });
    expect(sent).toBe(false);
    expect(runtimeRegistry.getLastAutoResumeFor(stored.sessionId)).toBe('an-earlier-reset');
  });

  it('reads its words only for its own reset', () => {
    const stored = waitingChat();
    expect(resumeWords.read(`${stored.sessionId}:${RESETS}`, stored)).toBe(ACCOUNT_RESUME_PROMPT);
    expect(
      resumeWords.read(`${stored.sessionId}:2026-12-07T09:00:00.000Z`, stored)
    ).toBeUndefined();
  });
});
