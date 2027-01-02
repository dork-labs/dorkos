import { describe, expect, it, vi } from 'vitest';
import {
  CodexLoadGuard,
  CodexLoadRestingError,
  LONGEST_WAIT_MS,
  MAX_LOADS_AT_ONCE,
} from '../../policy/profile-load.js';
import { CodexRpcTimeoutError } from '../protocol/errors.js';

const MINUTE = 60_000;
const timesOut = () => Promise.reject(new CodexRpcTimeoutError('thread/start', MINUTE));
const nothing = () => {};

function makeGuard() {
  const clock = { now: 0 };
  return { clock, guard: new CodexLoadGuard(() => clock.now) };
}

describe('chat loads can’t pile up', () => {
  it('sends nothing while a folder rests, twice as long each time, up to ten minutes', async () => {
    const { clock, guard } = makeGuard();
    const onTimeout = vi.fn();
    const rests: number[] = [];
    for (let i = 0; i < 6; i++) {
      const failed = await guard.run('/home', '/desk', timesOut, onTimeout).catch((err) => err);
      expect(failed).toBeInstanceOf(CodexLoadRestingError);
      rests.push(failed.waitMs / MINUTE);
      const load = vi.fn(async () => 'loaded');
      clock.now += failed.waitMs - 1;
      await expect(guard.run('/home', '/desk', load, onTimeout)).rejects.toThrow('Try again in');
      expect(load).not.toHaveBeenCalled();
      clock.now += 1;
    }
    expect(rests).toEqual([1, 2, 4, 8, 10, 10]);
    expect(onTimeout).toHaveBeenCalledTimes(6);
  });

  it('rests only the folder and home that timed out, and forgets it after a good load', async () => {
    const { clock, guard } = makeGuard();
    await guard.run('/home', '/desk', timesOut, nothing).catch(nothing);
    expect(() => guard.assertRested('/home', '/desk')).toThrow(CodexLoadRestingError);
    expect(() => guard.assertRested('/home', '/other')).not.toThrow();
    expect(() => guard.assertRested('/credits', '/desk')).not.toThrow();
    clock.now += MINUTE;
    await guard.run('/home', '/desk', async () => 'loaded', nothing);
    const again = await guard.run('/home', '/desk', timesOut, nothing).catch((err) => err);
    expect(again.waitMs).toBe(MINUTE);
  });

  it('passes on any other failure as it is, with no rest', async () => {
    const { guard } = makeGuard();
    const onTimeout = vi.fn();
    const refused = () => Promise.reject(new Error('refused'));
    await expect(guard.run('/home', '/desk', refused, onTimeout)).rejects.toThrow('refused');
    expect(onTimeout).not.toHaveBeenCalled();
    expect(() => guard.assertRested('/home', '/desk')).not.toThrow();
  });

  it('runs two at once per home, and sends the next when one ends unless its folder rests', async () => {
    const { guard } = makeGuard();
    const sent: string[] = [];
    const fails: Array<(err: Error) => void> = [];
    const load = (name: string, folder: string, home = '/home') => {
      const send = () => {
        sent.push(name);
        return new Promise<void>((_done, fail) => fails.push(fail));
      };
      return guard.run(home, folder, send, nothing).catch((err: Error) => err);
    };
    const first = load('a', '/a');
    void load('b', '/b');
    const sameFolder = load('a again', '/a');
    void load('c', '/c');
    void load('credits', '/a', '/credits');
    await vi.waitFor(() => expect(sent).toEqual(['a', 'b', 'credits']));
    expect(MAX_LOADS_AT_ONCE).toBe(2);
    fails[0]!(new CodexRpcTimeoutError('thread/start', MINUTE));
    expect(await first).toBeInstanceOf(CodexLoadRestingError);
    expect(await sameFolder).toBeInstanceOf(CodexLoadRestingError);
    await vi.waitFor(() => expect(sent).toEqual(['a', 'b', 'credits', 'c']));
  });

  it('stops waiting for a place after a while, rests nothing, and leaves the line', async () => {
    vi.useFakeTimers();
    try {
      const { guard } = makeGuard();
      const ends: Array<() => void> = [];
      const slow = () => new Promise<void>((done) => ends.push(done));
      void guard.run('/home', '/a', slow, nothing);
      void guard.run('/home', '/b', slow, nothing);
      const load = vi.fn(async () => 'loaded');
      const waited = guard.run('/home', '/c', load, nothing).catch((err: Error) => err);
      await vi.advanceTimersByTimeAsync(LONGEST_WAIT_MS);
      expect(await waited).toBeInstanceOf(CodexLoadRestingError);
      expect(load).not.toHaveBeenCalled();
      ends[0]!();
      await vi.advanceTimersByTimeAsync(0);
      await expect(guard.run('/home', '/c', load, nothing)).resolves.toBe('loaded');
    } finally {
      vi.useRealTimers();
    }
  });
});
