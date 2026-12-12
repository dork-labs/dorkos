/**
 * A helper's DorkOS tool calls after its turn ended (spec
 * `computer-side-starts-alone` §5.1; proofs D7 and D7b, C11-3), end to end on
 * Claude Code's glue: the hook names the helper, the reach names the run, the
 * port decides at the run the space side recorded, and the record counts it.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatLinks, eq, turnRuns } from '@dorkos/db';
import { runReference } from '@dorkos/shared/turn-port';
import { SESSIONS } from '../../../config/constants.js';
import { logger } from '../../../lib/logger.js';
import { resetAuditTrail } from '../../../services/record/audit/audit-trail.js';
import {
  clearTestHomes,
  registerEveryFolderAsHome,
} from '../../../services/core/agent-identity/__tests__/agent-home-fixture.js';
import { recordStopRequest, uninstallRunRecord } from '../../../services/runs/index.js';
import { createRunTurnLevels } from '../../../services/runs/turn-levels/run-turn-levels.js';
import { forgetLiveRuns } from '../../../services/session/turn-port/live-runs.js';
import {
  noteReadMark,
  resetLiveOutsiderTurns,
} from '../../../services/core/turn-power/live-outsider-turns.js';
import { setBackgroundCalls } from '../background-call-reads.js';
import { BACKGROUND_TOOL_ACTION, LIVE_HELPER_TOOL_ACTION } from '../background-calls.js';
import { reportBackgroundWork } from '../../../services/session/turn-port/background-work.js';
import type { StreamEvent } from '@dorkos/shared/types';
import {
  CHAT,
  HELPER,
  codeOf,
  endRun,
  levelOf,
  makeWorld,
  refusalsIn,
  runningRun,
  spawn,
  turn,
  warmServer,
  type Call,
  type World,
} from './background-port.fixture.js';

const T0 = Date.parse('2026-12-11T12:00:00.000Z');

let world: World;
let call: Call;

/** A run whose turn started HELPER and then ended; the helper is still out. */
async function endedRunWithHelper(): Promise<string> {
  const runId = runningRun(world);
  await turn(runId, { helpers: [HELPER] });
  endRun(world, runId);
  return runId;
}

beforeEach(async () => {
  registerEveryFolderAsHome();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  world = makeWorld();
  call = await warmServer(world);
});

afterEach(() => {
  clearTestHomes();
  vi.useRealTimers();
  setBackgroundCalls(undefined);
  uninstallRunRecord();
  resetAuditTrail();
  forgetLiveRuns();
  resetLiveOutsiderTurns();
  vi.restoreAllMocks();
});

describe('D7b: a registered helper of an ended run, inside the deadline', () => {
  it('runs, recorded as that run’s background work, and counted on the run', async () => {
    const runId = await endedRunWithHelper();
    vi.setSystemTime(T0 + 60_000);
    const answer = await call(HELPER);
    expect(answer.isError).toBeFalsy();
    expect(world.ran.map((r) => r.tool)).toEqual(['probe_read']);
    const record = world.audit.find((event) => event.action === BACKGROUND_TOOL_ACTION);
    expect(record).toMatchObject({
      source: { turnId: runId },
      links: { causedBy: `helper:${HELPER}`, refs: [runReference(runId)] },
      reason: expect.stringMatching(/Started by interactive.*marks: none/),
    });
    expect(createRunTurnLevels(world.store).of(runId)).toMatchObject({
      backgroundCalls: 1,
      backgroundElapsedMs: 60_000,
    });
  });

  it.each([
    ['the run ended at Full, the chat still Full', 'bypassPermissions', 'bypassPermissions', true],
    [
      'the run ended below Full, the chat raised to Full since',
      'default',
      'bypassPermissions',
      false,
    ],
    ['the run ended at Full, the chat lowered since', 'bypassPermissions', 'default', false],
  ])(
    'is decided at the stricter of the frozen level and the chat now: %s',
    async (_c, ended, now, full) => {
      world.frozen = { level: levelOf(ended), marks: {} };
      await endedRunWithHelper();
      world.session.permissionMode = now;
      expect((await call(HELPER)).isError).toBeFalsy();
      expect(world.ran[0]?.facts?.chosenFull).toBe(full);
    }
  );

  it('carries a mark the chat picked up after the run ended: ceiling-held, not Full', async () => {
    world.frozen = { level: levelOf('bypassPermissions'), marks: {} };
    await endedRunWithHelper();
    // After the end, a read in the chat hands it an outsider's words.
    noteReadMark(CHAT, undefined);
    expect((await call(HELPER)).isError).toBeFalsy();
    expect(world.ran[0]?.facts).toMatchObject({ chosenFull: false, ceilinged: true });
    // Its record carries the mark it was decided at.
    const record = world.audit.find((event) => event.action === BACKGROUND_TOOL_ACTION);
    expect(record?.reason).toContain('marks: outside words');
  });

  it.each<[string, () => undefined, string]>([
    ['cannot tell', () => undefined, 'not_your_run'],
    [
      'throws',
      () => {
        throw new Error('marks store gone');
      },
      'tools_unavailable',
    ],
  ])('is refused when the read of the chat’s marks now %s', async (_c, read, code) => {
    await endedRunWithHelper();
    world.marksNow = read;
    expect(codeOf(await call(HELPER))).toBe(code);
    expect(world.ran).toEqual([]);
  });
});

describe('D7: refused, nothing runs, the refusal logged', () => {
  it.each<[string, (runId: string) => void | Promise<void>, string, string?]>([
    // A restart leaves no marker: the call names no run, and is never passed on.
    [
      'after a restart: no live run and no marker',
      () => forgetLiveRuns(),
      'no run in this process',
    ],
    [
      'an unregistered helper (the run names no such item)',
      () => {},
      'a helper the run never registered',
      'agent-helper-made-up-2',
    ],
    ['a main-thread call naming the ended run', () => {}, 'a run that is not live', ''],
    [
      'a person’s stop, asked after the run ended',
      () => void recordStopRequest(CHAT, { via: 'stop' }),
      'a run asked to stop or pause',
    ],
    ['the agent paused after the run ended', () => void (world.paused = true), 'a paused agent'],
    [
      'the agent’s level lowered below the run’s',
      () => void (world.agentLevel = levelOf('plan')),
      'an agent whose level was lowered',
    ],
    [
      'the deadline passed',
      () => vi.setSystemTime(T0 + SESSIONS.BACKGROUND_WORK_PARK_CEILING_MS + 1),
      'past the deadline after its run ended',
    ],
    [
      'its frozen marks missing on the ended run',
      (runId) =>
        void world.db
          .update(turnRuns)
          .set({ frozenMarks: null })
          .where(eq(turnRuns.id, runId))
          .run(),
      'a run with no frozen level',
    ],
    [
      'the chat moved to a new chat',
      () => {
        const at = new Date().toISOString();
        world.db
          .insert(chatLinks)
          .values({
            toSessionId: 'chat-made-up-next',
            fromSessionId: CHAT,
            fromRuntime: 'claude-code',
            toRuntime: 'codex',
            why: 'person',
            seed: null,
            createdAt: at,
            createdBy: null,
          } as never)
          .run();
      },
      'the run’s chat ended',
    ],
  ])('%s', async (_case, after, why, helper = HELPER) => {
    await after(await endedRunWithHelper());
    const warn = vi.spyOn(logger, 'warn');
    const answer = await call(helper === '' ? undefined : helper);
    expect(codeOf(answer)).toBe('not_your_run');
    expect(refusalsIn(warn)).toEqual([why]);
    expect(world.ran).toEqual([]);
    expect(world.audit.some((event) => event.action === BACKGROUND_TOOL_ACTION)).toBe(false);
  });

  // Landed while the rule waits on the agent's level now: read again before anything runs.
  it.each<[string, (runId: string) => void, string]>([
    ['a stop', () => void recordStopRequest(CHAT, { via: 'stop' }), 'a run asked to stop or pause'],
    [
      'the frozen level gone, so the call could not be counted',
      (runId) =>
        void world.db
          .update(turnRuns)
          .set({ frozenLevel: null })
          .where(eq(turnRuns.id, runId))
          .run(),
      'a call that could not be recorded',
    ],
    ['the audit trail gone', () => resetAuditTrail(), 'a call that could not be recorded'],
  ])('%s, landing during the level read', async (_case, land, why) => {
    const runId = await endedRunWithHelper();
    world.duringLevelRead = () => land(runId);
    const warn = vi.spyOn(logger, 'warn');
    expect(codeOf(await call(HELPER))).toBe('not_your_run');
    expect(refusalsIn(warn)).toEqual([why]);
    expect(world.ran).toEqual([]);
  });

  it('a run with no registered background work: its helper-less end leaves nothing to call from', async () => {
    const runId = runningRun(world);
    await turn(runId);
    endRun(world, runId);
    expect(codeOf(await call(HELPER))).toBe('not_your_run');
    expect(world.ran).toEqual([]);
  });

  it('an older run’s helper, once a newer run starts: refused during it and after it ends', async () => {
    await endedRunWithHelper();
    const newer = runningRun(world);
    let during: string | undefined;
    const warn = vi.spyOn(logger, 'warn');
    await turn(newer, { during: async () => void (during = codeOf(await call(HELPER))) });
    endRun(world, newer);
    expect(during).toBe('not_your_run');
    expect(refusalsIn(warn)).toEqual(['an older run’s helper']);
    expect(codeOf(await call(HELPER))).toBe('not_your_run');
    expect(world.ran).toEqual([]);
  });
});

describe('a helper of the chat’s live run, registered or not (Security S4 a)', () => {
  it('spawned in the live run: that run’s own call while the turn runs, audited as the helper’s; refused once it ends', async () => {
    const runId = runningRun(world);
    let during: string | undefined = 'not called';
    // Its `task_started` never registered it: a fork, a workflow agent, or one that raced.
    await turn(runId, {
      during: async () => {
        await spawn(world, HELPER);
        during = codeOf(await call(HELPER));
      },
    });
    endRun(world, runId);
    const warn = vi.spyOn(logger, 'warn');
    expect(during).toBeUndefined();
    expect(world.audit.find((event) => event.action === LIVE_HELPER_TOOL_ACTION)).toMatchObject({
      source: { turnId: runId },
      links: { causedBy: `helper:${HELPER}` },
    });
    // No ended-run pass for a helper the run never registered.
    expect(codeOf(await call(HELPER))).toBe('not_your_run');
    expect(refusalsIn(warn)).toEqual(['a helper the run never registered']);
    expect(world.ran).toHaveLength(1);
  });

  // The run the hook context names is a claim: accepted only when it is the run the
  // space's record holds live for the chat at the call.
  it.each<[string, (runId: string) => void, string]>([
    [
      'the record holds another run live (a mismatched id)',
      (runId) => {
        world.db.update(turnRuns).set({ status: 'ended' }).where(eq(turnRuns.id, runId)).run();
        runningRun(world);
      },
      'a helper the run never registered',
    ],
    ['the process names no run (a missing id)', () => forgetLiveRuns(), 'no run in this process'],
  ])('is refused mid-turn when %s', async (_case, mismatch, why) => {
    const runId = runningRun(world);
    let during: string | undefined;
    const warn = vi.spyOn(logger, 'warn');
    await turn(runId, {
      during: async () => {
        mismatch(runId);
        during = codeOf(await call(HELPER));
      },
    });
    expect(during).toBe('not_your_run');
    expect(refusalsIn(warn)).toEqual([why]);
    expect(world.ran).toEqual([]);
  });

  it('an older turn’s fork, first calling during a newer turn, is refused', async () => {
    const first = runningRun(world);
    // Spawned in the first turn, never registered, and silent until the next turn runs.
    await turn(first, { during: () => spawn(world, HELPER) });
    endRun(world, first);
    const next = runningRun(world);
    let during: string | undefined;
    const warn = vi.spyOn(logger, 'warn');
    await turn(next, { during: async () => void (during = codeOf(await call(HELPER))) });
    expect(during).toBe('not_your_run');
    expect(refusalsIn(warn)).toEqual(['a helper not seen spawning in this run']);
    expect(world.ran).toEqual([]);
  });

  it.each<[string, string | 'none', string | undefined]>([
    ['spawned by the live turn’s main thread works', 'main', undefined],
    ['spawned by an older turn’s helper is refused', 'agent-helper-made-up-old', 'not_your_run'],
    ['spawned with no spawn call seen (a workflow) is refused', 'none', 'not_your_run'],
  ])('an unregistered helper %s', async (_case, by, code) => {
    const first = runningRun(world);
    await turn(first, { during: () => spawn(world, 'agent-helper-made-up-old') });
    endRun(world, first);
    const next = runningRun(world);
    let during: string | undefined = 'not called';
    await turn(next, {
      during: async () => {
        await spawn(world, HELPER, by);
        during = codeOf(await call(HELPER));
      },
    });
    expect(during).toBe(code);
  });

  it('an unregistered helper never seen spawning, calling mid-turn, is refused', async () => {
    const runId = runningRun(world);
    let during: string | undefined;
    const warn = vi.spyOn(logger, 'warn');
    await turn(runId, { during: async () => void (during = codeOf(await call(HELPER))) });
    expect(during).toBe('not_your_run');
    expect(refusalsIn(warn)).toEqual(['a helper not seen spawning in this run']);
    expect(world.ran).toEqual([]);
  });

  it('a main-thread call is unchanged while an unregistered helper runs', async () => {
    const runId = runningRun(world);
    let during: string | undefined = 'not called';
    await turn(runId, {
      during: async () => {
        await spawn(world, HELPER);
        during = codeOf(await call());
      },
    });
    expect(during).toBeUndefined();
  });

  it('is decided per call from the live run: a stop written mid-turn refuses the next one', async () => {
    const runId = runningRun(world);
    const answers: (string | undefined)[] = [];
    await turn(runId, {
      during: async () => {
        await spawn(world, HELPER);
        answers.push(codeOf(await call(HELPER)));
        recordStopRequest(CHAT, { via: 'stop' });
        answers.push(codeOf(await call(HELPER)));
      },
    });
    expect(answers).toEqual([undefined, 'not_your_run']);
  });

  it('a `task_started` landing after its run ended registers nothing, so the helper stays refused', async () => {
    const runId = runningRun(world);
    await turn(runId);
    endRun(world, runId);
    reportBackgroundWork(runId, 'claude-code', {
      type: 'background_task_started',
      data: { taskId: HELPER, taskType: 'agent', startedAt: Date.now(), description: 'Late' },
    } as StreamEvent);
    const warn = vi.spyOn(logger, 'warn');
    expect(codeOf(await call(HELPER))).toBe('not_your_run');
    expect(refusalsIn(warn)).toContain('a helper the run never registered');
  });
});
