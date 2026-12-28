/**
 * @vitest-environment node
 *
 * The runner lease's proofs between a home and two agent computers over the
 * wire (spec `space-computer-contract` §9 and §12, L1 to L10; step W18). The
 * shared wire suite gives each home one computer, so the cases that need two
 * live here, on the home startup composes (`two-computers-rig.ts`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { RUNNER_LEASE_MAX_LIFE_MS } from '@dorkos/shared/wire/status';
import { RUNNER_LEASE_VIEW_MS } from '../../../services/core/hub-relay/runner-lease/home-runner-leases.js';
import { remoteQueueFor } from '../../../services/session/remote-queue/remote-queue-seat.js';
import { TestHome } from './two-computers-rig.js';

/** Long enough for a status, its answer, the facts and the status after them. */
const SOON = 90_000;
const HOUR = 3_600_000;

// A case steps through many minutes, a second at a time.
vi.setConfig({ testTimeout: 60_000 });

let home: TestHome;
beforeAll(async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  home = await TestHome.start();
}, 60_000);
afterEach(() => home.retire());
afterAll(() => {
  home?.stop();
  vi.useRealTimers();
});

describe('a start that reaches a computer without the agent’s lease (L1)', () => {
  it('waits, with a fault on the computer’s record and nothing cancelled, when no move is under way', async () => {
    const { a, agentId } = await home.twoComputers();
    // Gone just after a status named it: the home still counts it as held.
    a.leases.release(agentId);
    const { runId } = home.say(agentId, 'Water the plants.');
    await home.until(() => home.run(runId).waitReason === 'moving', 5_000);
    expect(home.run(runId).status).toBe('queued');
    expect(home.faults(a)).toBe(1);
    expect(a.ran(runId)).toBe(false);
    // Its next status is answered with the lease again, and the run goes.
    await home.until(() => a.ran(runId), SOON);
  });

  it('waits out a move and starts on the new computer once that one’s status names the lease', async () => {
    const { a, b, agentId } = await home.twoComputers();
    a.cut();
    expect(home.move(agentId, b).ok).toBe(true);
    const { runId } = home.say(agentId, 'Water the plants.');
    await home.until(() => home.run(runId).waitReason === 'moving', 5_000);
    a.back();
    await home.until(() => a.connected, SOON);
    // Even a start sent past the home's own checks is refused there, by the computer itself.
    a.leases.release(agentId);
    expect(await home.rawStart(a, agentId)).toMatchObject({
      ok: true,
      body: { refused: 'not_this_computer' },
    });
    await home.until(() => b.ran(runId), RUNNER_LEASE_VIEW_MS + SOON);
    expect(b.leases.holds(agentId)).toBe(true);
    expect(a.starts()).toEqual([]);
    expect([home.faults(a), home.faults(b)]).toEqual([0, 0]);
  });
});

describe('a move between two computers that are both there (L2, L8)', () => {
  it('drops the background copy, runs the next turn on the new one, and a tool call from there works', async () => {
    const { a, b, agentId } = await home.twoComputers();
    const first = await home.turn(a, agentId, { background: 'bash-1' });
    expect(a.rules.decides(first.runId, 'bash-1')).toBe(true);

    expect(home.move(agentId, b).ok).toBe(true);
    await home.pass(1_000);
    expect(a.rules.decides(first.runId, 'bash-1')).toBe(false);
    expect(home.audited(first.runId)).toContainEqual({
      action: 'hub.relay.rules.background_dropped',
      reason: expect.stringContaining('moved'),
    });
    const next = home.say(agentId, 'Sweep the floor.');
    await home.begin(b, next);
    expect(a.ran(next.runId)).toBe(false);
    expect(home.where(agentId)).toEqual({ hostId: b.hostId, phase: undefined });

    const call = { op: 'tools.call', agentId, sessionId: next.chat, runId: next.runId };
    const probe = (name: string) => ({ ...call, tool: 'probe_read', input: { name } }) as never;
    expect(await home.answer(b.call(probe('from-new')))).toMatchObject({
      ok: true,
      body: { ok: true },
    });
    // The old computer's word about the agent counts for nothing now.
    expect(await home.answer(a.call(probe('from-old')))).not.toMatchObject({ body: { ok: true } });
    expect(home.toolsRun).toEqual(['from-new']);
  });

  it('waits for the later of the lease’s end and the copy’s when the drop never arrives', async () => {
    const { a, b, agentId } = await home.twoComputers();
    const first = await home.turn(a, agentId, { background: 'bash-1' });
    a.cut();
    expect(home.move(agentId, b).ok).toBe(true);
    const { runId } = home.say(agentId, 'Sweep the floor.');
    await home.pass(60_000);
    // The computer never heard of it: its copy still decides, so nobody else may start.
    expect(a.rules.decides(first.runId, 'bash-1')).toBe(true);
    expect(home.where(agentId)).toEqual({ hostId: a.hostId, phase: 'draining' });
    let endedAt = 0;
    await home.until(() => {
      if (endedAt === 0 && !a.rules.decides(first.runId, 'bash-1')) endedAt = performance.now();
      return b.ran(runId);
    }, RUNNER_LEASE_VIEW_MS + SOON);
    expect(endedAt).toBeGreaterThan(0);
    expect(b.startedAt.get(runId)!).toBeGreaterThan(endedAt);
  });
});

describe('a move while the old computer is away (L4)', () => {
  it('goes through once its lease has ended in the home’s view, and refuses it every start when it is back', async () => {
    const { a, b, agentId } = await home.twoComputers();
    a.cut();
    const cutAt = performance.now();
    expect(home.move(agentId, b).ok).toBe(true);
    await home.until(() => home.where(agentId).hostId === b.hostId, RUNNER_LEASE_VIEW_MS + SOON);
    // Counted from its last status, at most 30 seconds before the cut.
    expect(performance.now() - cutAt).toBeGreaterThan(RUNNER_LEASE_VIEW_MS - 31_000);
    a.back();
    await home.until(() => a.connected && home.where(agentId).phase === undefined, SOON);
    await home.pass(65_000);
    expect(a.leases.holds(agentId)).toBe(false);
    expect(await home.rawStart(a, agentId)).toMatchObject({
      body: { refused: 'not_this_computer' },
    });
    await home.turn(b, agentId);
    expect(a.starts()).toEqual([]);
  });
});

describe('an old computer that was cut off and never knew (L6)', () => {
  it('has ended the agent by its own clock, even a slow one, before the new one starts it', async () => {
    const { a, b, agentId } = await home.twoComputers();
    // A fifth slow: its five minutes last six and a quarter of the home's.
    const { runId: old } = await home.turn(a, agentId, { background: 'bash-1' });
    a.cut();
    a.runClockAt(0.8);
    expect(home.move(agentId, b).ok).toBe(true);
    const { runId } = home.say(agentId, 'Sweep the floor.');
    await home.until(() => b.ran(runId), RUNNER_LEASE_VIEW_MS + SOON);
    const lapse = a.lapses.find((one) => one.agentId === agentId)!;
    expect(lapse.at).toBeLessThan(b.startedAt.get(runId)!);
    expect(a.rules.holdsCopyOf(agentId)).toBe(false);
    expect(a.rules.decides(old, 'bash-1')).toBe(false);
    expect(a.ran(runId)).toBe(false);
  });
});

describe('a message that waits for the old computer when the agent moves (L9)', () => {
  it('starts a new chat’s on the new computer, and keeps one of a chat that ran on the old', async () => {
    const { a, b, agentId } = await home.twoComputers();
    const { chat } = await home.turn(a, agentId);
    a.cut();
    await home.pass(5_000);
    const fresh = home.say(agentId, 'Start something new.');
    const bound = home.say(agentId, 'Go on with that.', chat);
    await home.pass(5_000);
    const { status, waitReason } = home.run(fresh.runId);
    expect({ status, waitReason }).toEqual({ status: 'queued', waitReason: 'computer_away' });

    expect(home.move(agentId, b).ok).toBe(true);
    await home.until(() => b.ran(fresh.runId), RUNNER_LEASE_VIEW_MS + SOON);
    a.back();
    await home.until(() => a.connected, SOON);
    await home.pass(65_000);
    expect(home.run(bound.runId)).toMatchObject({
      status: 'queued',
      waitReason: 'bound_elsewhere',
    });
    expect([a.ran(bound.runId), b.ran(bound.runId)]).toEqual([false, false]);

    expect(remoteQueueFor(chat)!.remove(chat, bound.runId)).toMatchObject({
      content: 'Go on with that.',
    });
    expect(home.run(bound.runId).status).toBe('cancelled');
  });
});

describe('wall clocks that jump while a lease is held (L10)', () => {
  it('ends no lease early and none late, on either side', async () => {
    const { a, b, agentId } = await home.twoComputers();
    for (const jump of [HOUR, -2 * HOUR, HOUR]) {
      vi.setSystemTime(Date.now() + jump);
      // The computer's own wall clock is set back an hour each time.
      a.wallOffset -= jump + HOUR;
      await home.pass(35_000);
      expect(a.leases.holds(agentId)).toBe(true);
    }
    expect(a.lapses).toEqual([]);
    a.cut();
    const cutAt = performance.now();
    expect(home.move(agentId, b).ok).toBe(true);
    vi.setSystemTime(Date.now() + HOUR);
    a.wallOffset -= 2 * HOUR;
    await home.until(() => home.where(agentId).hostId === b.hostId, RUNNER_LEASE_VIEW_MS + SOON);
    const placedAfter = performance.now() - cutAt;
    const lapsedAfter = a.lapses[0]!.at - cutAt;
    // Both are counted from its last status, up to 30 seconds before the cut.
    expect(lapsedAfter).toBeGreaterThan(RUNNER_LEASE_MAX_LIFE_MS - 32_000);
    expect(lapsedAfter).toBeLessThanOrEqual(RUNNER_LEASE_MAX_LIFE_MS + 1_000);
    expect(placedAfter).toBeGreaterThan(RUNNER_LEASE_VIEW_MS - 32_000);
    expect(placedAfter).toBeLessThanOrEqual(RUNNER_LEASE_VIEW_MS + 31_000);
    vi.setSystemTime(Date.now() - HOUR);
  });

  it('ends the computer’s leases when its own wall clock runs ahead, and its next status brings them back', async () => {
    const { a, agentId } = await home.twoComputers();
    a.wallOffset += HOUR;
    expect(a.leases.holds(agentId)).toBe(false);
    expect(a.lapses).toHaveLength(1);
    await home.until(() => a.leases.holds(agentId), SOON);
  });
});
