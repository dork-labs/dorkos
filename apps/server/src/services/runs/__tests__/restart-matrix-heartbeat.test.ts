/**
 * A heartbeat's turn a restart cut (spec `heartbeats` §3.4): a report beat is run again by its
 * heartbeat, so recovery leaves its turn alone; any other beat's turn is carried on as before.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { heartbeatBeats } from '@dorkos/db';
import { isReportBeatRun } from '../../heartbeats/raises/cut-beat.js';
import { lostWorkKey } from '../recovery/lost-work.js';
import {
  AGENT,
  boot,
  deadBoot,
  h,
  kill,
  pass,
  runningRun,
  setUpHarness,
  tearDownHarness,
} from './restart-harness.js';

beforeEach(setUpHarness);
afterEach(tearDownHarness);

it.each([
  ['report', 'quiet', 0],
  ['pulse', 'continued', 1],
] as const)('a %s beat’s cut turn is decided %s', async (kind, decision, followUps) => {
  h.db
    .insert(heartbeatBeats)
    .values({
      id: 'beat-1',
      agentId: AGENT.id,
      startedAt: new Date(h.now - 1000).toISOString(),
      kind,
      wake: 'timer',
    })
    .run();
  const heldWork = {
    key: h.sessionId,
    sessionId: h.sessionId,
    cwd: AGENT.home,
    since: h.now,
    runtime: h.inner.type,
  };
  const cut = runningRun(deadBoot().store, { origin: { kind: 'heartbeat' } });
  kill();
  h.declares = { ...h.declares, wakesForLostBackgroundWork: true };
  boot(
    { lostWork: [heldWork] },
    { recovery: { startsAgain: (run) => isReportBeatRun(h.db, run) } }
  );
  expect(h.record!.store.get(cut.id)?.endingDetail.restart).toBe(decision);
  const saved = h.record!.effects.listForRun(cut.id).map((effect) => effect.kind);
  expect(saved.filter((name) => name === 'continue_after_restart')).toHaveLength(followUps);
  // The work that died with the turn wakes nobody beside the rerun, or rides the carry-on.
  expect(h.record!.effects.byKey(lostWorkKey(heldWork))).toBeUndefined();
  await pass();
});
