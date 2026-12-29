/**
 * `turn.stop` on an agent computer (W20 S2, O9): the runtime has 10 seconds to
 * confirm, then this computer ends the chat's processes itself, checks they
 * are gone, and takes the run's rules away when it can't tell.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { turnStartOf } from '../../../hub-relay/__tests__/wire-turns-parts.js';
import { RUN } from '../../rules-copy/__tests__/rules-fixture.js';
import { CHAT, RUNTIME, SEND, takerParts } from './taker-parts.js';

const STOP = { op: 'turn.stop', runId: RUN } as const;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

async function running() {
  const parts = takerParts();
  parts.put();
  await parts.serve(turnStartOf(RUN));
  parts.started();
  return parts;
}

describe('turn.stop', () => {
  it('answers the runtime’s own receipt, and the run ends stopped on it', async () => {
    const parts = await running();
    const receipt = { outcome: 'acked', runtime: RUNTIME } as const;
    parts.face.stop.mockResolvedValue(receipt);
    expect(await parts.serve(STOP)).toEqual(receipt);
    parts.turns.report({ kind: 'ended', runId: RUN, ending: 'completed' });
    expect(parts.facts.at(-1)).toEqual({ kind: 'ended', runId: RUN, ending: 'stopped', receipt });
    expect(parts.runtime.endSessionsWhere).not.toHaveBeenCalled();
  });

  it.each([
    ['never answers', () => new Promise<never>(() => undefined)],
    ['cannot confirm', async () => ({ outcome: 'unconfirmed', runtime: RUNTIME }) as const],
  ])(
    'ends the chat’s processes after 10 seconds when the runtime %s, and answers closed',
    async (_name, stop) => {
      const parts = await running();
      parts.face.stop.mockImplementation(stop);
      const answered = vi.fn();
      const done = parts.serve(STOP).then(answered);
      await vi.advanceTimersByTimeAsync(9_999);
      expect(parts.live).toContain(CHAT);
      expect(answered).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await done;
      const receipt = { outcome: 'closed', reason: 'ack-timeout', runtime: RUNTIME };
      expect(answered).toHaveBeenCalledWith(receipt);
      expect(parts.live.size).toBe(0);
      // The run ends stopped, once, whatever its turn says later.
      parts.turns.report({ kind: 'ended', runId: RUN, ending: 'failed' });
      expect(parts.facts.filter((fact) => fact.kind === 'ended')).toEqual([
        { kind: 'ended', runId: RUN, ending: 'stopped', receipt },
      ]);
    }
  );

  it('gives a chat whose process had already died a real end', async () => {
    const parts = await running();
    parts.face.stop.mockResolvedValue({ outcome: 'not-running', runtime: RUNTIME });
    parts.live.clear();
    const done = parts.serve(STOP);
    await vi.advanceTimersByTimeAsync(10_000);
    const receipt = { outcome: 'closed', reason: 'ack-timeout', runtime: RUNTIME };
    expect(await done).toEqual(receipt);
    expect(parts.facts.at(-1)).toEqual({ kind: 'ended', runId: RUN, ending: 'stopped', receipt });
  });

  it.each([
    ['the runtime ends nothing', async () => [], 0],
    ['the runtime says it ended the chat and its process is still up', async () => [CHAT], 0],
    ['ending it never settles', () => new Promise<never>(() => undefined), 17_000],
  ])(
    'is unconfirmed when %s, and the run may do nothing more, however its copy is renewed',
    async (_name, end, wait) => {
      const parts = await running();
      const object = parts.holder.build(SEND);
      expect(parts.holder.current(object)).toBeDefined();
      parts.face.stop.mockImplementation(() => new Promise<never>(() => undefined));
      parts.runtime.endSessionsWhere.mockImplementation(end);
      const done = parts.serve(STOP);
      await vi.advanceTimersByTimeAsync(10_000 + wait);
      expect(await done).toEqual({ outcome: 'unconfirmed', runtime: RUNTIME });
      expect(parts.facts.some((fact) => fact.kind === 'ended')).toBe(false);
      expect(parts.taker.status().held).toMatchObject([{ runId: RUN }]);

      expect(parts.holder.current(object)).toBeUndefined();
      // A status answer signed before the home heard of it brings a newer copy.
      expect(parts.put({ version: 9 })).toEqual({ ok: false, refusal: 'run_ended' });
      expect(parts.holder.current(object)).toBeUndefined();
      expect(await parts.serve(turnStartOf(RUN))).toEqual({ refused: 'already_held' });
    }
  );

  it('ends one chat of a process that serves others by the runtime’s word alone', async () => {
    const parts = await running();
    parts.face.stop.mockResolvedValue({ outcome: 'unconfirmed', runtime: RUNTIME });
    parts.live.add('another-chat');
    const done = parts.serve(STOP);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await done).toMatchObject({ outcome: 'closed' });
    expect(parts.endProcesses.mock.calls[0]![0]).toEqual([]);
    expect([...parts.live]).toEqual(['another-chat']);
  });

  it.each([
    ['all gone', true, 'closed'],
    ['not all gone', false, 'unconfirmed'],
  ])('asks the operating system about a chat’s own processes: %s', async (_name, gone, outcome) => {
    const parts = await running();
    const own = [{ pid: 4_242, startedAt: 'Fri Dec 25 04:00:00 2026' }];
    parts.runtime.processesOf = () => (parts.live.has(CHAT) ? own : []);
    parts.endProcesses.mockImplementation(async (_roots, endChat) => {
      // The rules went first: nothing the run asks for is allowed while it is being ended.
      expect(parts.rules.hasValidCopy(RUN)).toBe(false);
      await endChat();
      return gone;
    });
    const done = parts.serve(STOP);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await done).toMatchObject({ outcome });
    expect(new Set(parts.endProcesses.mock.calls[0]![0])).toEqual(new Set(own));
  });

  it.each([
    ['its shell is gone too', true, 'closed'],
    ['its shell is still up', false, 'unconfirmed'],
  ])('checks a runtime’s own closed: %s', async (_name, gone, outcome) => {
    const parts = await running();
    const own = { pid: 4_242, startedAt: 'Fri Dec 25 04:00:00 2026' };
    const shell = { pid: 4_243, startedAt: 'Fri Dec 25 04:00:01 2026' };
    parts.runtime.processesOf = () => (parts.live.has(CHAT) ? [own] : []);
    parts.listProcesses.mockImplementation((roots) => (roots.length > 0 ? [...roots, shell] : []));
    parts.face.stop.mockImplementation(async () => {
      parts.live.clear();
      return { outcome: 'closed', reason: 'ack-timeout', runtime: RUNTIME };
    });
    parts.endProcesses.mockImplementation(async (_roots, endChat) => {
      await endChat();
      parts.turns.report({ kind: 'ended', runId: RUN, ending: 'failed' });
      return gone;
    });
    expect(await parts.serve(STOP)).toMatchObject({ outcome });
    expect(parts.endProcesses.mock.calls[0]![0]).toEqual([own, shell]);
    // The turn ended while that was checked: it says stopped, and claims no more.
    expect(parts.facts.at(-1)).toMatchObject({
      ending: 'stopped',
      receipt: { outcome: 'unconfirmed' },
    });
  });

  it('is unconfirmed when what the chat started could not be listed before it closed', async () => {
    const parts = await running();
    parts.runtime.processesOf = () => [];
    parts.listProcesses.mockReturnValue(undefined);
    parts.face.stop.mockResolvedValue({ outcome: 'closed', runtime: RUNTIME });
    expect(await parts.serve(STOP)).toMatchObject({ outcome: 'unconfirmed' });
  });

  it('is unconfirmed when a runtime goes quiet without saying the chat ended', async () => {
    const parts = await running();
    parts.runtime.endSessionsWhere.mockImplementation(async () => {
      parts.live.clear();
      return [];
    });
    const done = parts.serve(STOP);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await done).toMatchObject({ outcome: 'unconfirmed' });
  });

  it('is unconfirmed when a process may run that the runtime cannot name', async () => {
    const parts = await running();
    parts.runtime.processesOf = () => undefined;
    const done = parts.serve(STOP);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await done).toMatchObject({ outcome: 'unconfirmed' });
  });

  it('stops one background item only, and leaves the turn alone', async () => {
    const parts = await running();
    const receipt = { outcome: 'acked', runtime: RUNTIME } as const;
    parts.face.stop.mockResolvedValue(receipt);
    expect(await parts.serve({ ...STOP, backgroundWorkId: 'shell-1' })).toEqual(receipt);
    expect(parts.face.stop.mock.calls).toEqual([[RUN, 'shell-1']]);
    expect(parts.feed.stopAsked(RUN)).toBe(false);
    parts.turns.report({ kind: 'ended', runId: RUN, ending: 'completed' });
    expect(parts.facts.at(-1)).toEqual({ kind: 'ended', runId: RUN, ending: 'completed' });
  });

  it('marks a turn still starting, so it never runs, and lets the run go', async () => {
    const parts = takerParts();
    parts.put();
    await parts.serve(turnStartOf(RUN));
    const done = parts.serve(STOP);
    // The launch reads the mark last before the runtime, and drops the run.
    expect(parts.feed.stopAsked(RUN)).toBe(true);
    parts.feed.cancel(RUN, 'stopped');
    expect(await done).toEqual({
      outcome: 'not-running',
      reason: 'no-open-turn',
      runtime: 'unknown',
    });
    expect(parts.taker.status().held).toEqual([]);
    expect(parts.face.stop).not.toHaveBeenCalled();
    // A launch that missed the mark can't record its start any more, so it sends no words.
    expect(() => parts.started()).toThrow(/no longer held/u);
  });
});
