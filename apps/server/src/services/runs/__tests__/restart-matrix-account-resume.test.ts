/**
 * K22, K23 (T6e, DOR-5511, spec `turns-survive-restarts` §3.9): an account's
 * automatic resume that waits for a slot is a run whose words have a source,
 * so a kill while it waits loses nothing, and the resume runs once; a plan
 * that stopped waiting while the process was down cancels it and rolls the
 * reset's mark back, so the reset is tried again.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ACCOUNT_RESUME_PROMPT } from '@dorkos/shared/account-usage';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import { ACCOUNT_RESUME_SOURCE, sendResume } from '../../session/fleet/resume-launch.js';
import { resumeMarks, resumeWords } from '../../session/fleet/resume-service.js';
import {
  SessionLimitStore,
  setSessionLimitStore,
} from '../../session/fleet/session-limit-store.js';
import { createRunRecord, recoverRuns } from '../index.js';
import { registerClaudeCodeFacts } from '../../../startup/register-claude-code-facts.js';
import {
  AGENT,
  DEAD_EPOCH,
  boot,
  h,
  kill,
  pass,
  setUpHarness,
  tearDownHarness,
} from './restart-harness.js';

registerClaudeCodeFacts();

const RESETS = '2026-11-30T09:00:00.000Z';
const SINCE = '2026-11-29T09:00:00.000Z';
let limits: SessionLimitStore;

beforeEach(async () => {
  await setUpHarness();
  limits = new SessionLimitStore(h.db, () => new Date());
  setSessionLimitStore(limits);
  limits.upsert({
    sessionId: h.sessionId,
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
});

afterEach(async () => {
  setSessionLimitStore(undefined);
  await tearDownHarness();
});

/** The dying boot saves the resume, which waits for a slot. */
async function resumeWaitsThenDies(): Promise<string> {
  const dying = createRunRecord(h.db, {
    epoch: DEAD_EPOCH,
    now: () => h.now,
    ownerHolds: () => true,
    admission: { admit: () => ({ wait: 'machine_full' }) },
  });
  dying.port.registerSource(ACCOUNT_RESUME_SOURCE, resumeWords);
  expect(
    await sendResume({
      stored: limits.get(h.sessionId)!,
      previous: null,
      hold: {},
      marks: resumeMarks,
      cwd: AGENT.home,
      port: dying.port,
      launch: { meshCore: undefined, roomSessionPlace: undefined },
    })
  ).toBe(true);
  const [run] = dying.store.listForChat(h.sessionId);
  kill();
  return run!.id;
}

/** The next boot, with the resume's source registered before recovery's first pass. */
function bootWithResumes(): void {
  boot({}, { recover: false });
  h.record!.port.registerSource(ACCOUNT_RESUME_SOURCE, resumeWords);
  recoverRuns({});
}

describe('K22: an account’s resume that waits for a slot survives a kill', () => {
  it('runs once after the restart, under its own identity', async () => {
    // Purpose: fails if a waiting resume's words live only in memory, or it runs twice.
    const runId = await resumeWaitsThenDies();
    bootWithResumes();
    expect(h.record!.store.get(runId)).toMatchObject({ status: 'queued' });
    await pass();
    await pass();
    expect(h.answered).toEqual([ACCOUNT_RESUME_PROMPT]);
    expect(runtimeRegistry.getLastAutoResumeFor(h.sessionId)).toBe(RESETS);

    kill();
    bootWithResumes();
    await pass();
    expect(h.answered).toEqual([ACCOUNT_RESUME_PROMPT]);
  });
});

describe('K23: a resume whose plan stopped waiting while the process was down', () => {
  it('never starts, and its reset is marked as not resumed', async () => {
    // Purpose: fails if a resume outlives its plan across a restart, or its mark stays set.
    const runId = await resumeWaitsThenDies();
    limits.update(h.sessionId, SINCE, { plan: { mode: 'ask' }, state: 'limited' });
    bootWithResumes();
    await pass();
    await pass();
    expect(h.answered).toEqual([]);
    expect(h.record!.store.get(runId)).toMatchObject({ status: 'cancelled' });
    expect(runtimeRegistry.getLastAutoResumeFor(h.sessionId)).toBeNull();
  });
});
