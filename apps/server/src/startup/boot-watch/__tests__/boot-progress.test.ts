/**
 * The boot beat: it tells the desktop hook the server is alive, times the gaps
 * between beats, and says once how the start went. Only the clock is faked; a
 * blocked event loop is a jump of the system time with no timer let run.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BOOT_BEAT_MS, createBootProgress } from '../boot-progress.js';
import { DESKTOP_MIGRATION_PHASE } from '../migration-phase.js';

/** A boot reporter over a recording hook and a recording log. */
function recorded(hook?: () => void) {
  const events: unknown[] = [];
  const lines: string[] = [];
  const scope = {
    [DESKTOP_MIGRATION_PHASE]: (event: unknown) => {
      events.push(event);
      hook?.();
    },
  };
  const boot = createBootProgress({ scope, log: (line) => lines.push(line) });
  return { boot, events, lines };
}

/** Hold the event loop for `ms`, the way synchronous database work does. */
function block(ms: number): void {
  vi.setSystemTime(Date.now() + ms);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('createBootProgress', () => {
  it('tells the hook it is alive at once and every few seconds', () => {
    const { boot, events } = recorded();

    boot.start();
    expect(events).toEqual([{ phase: 'alive', step: 'start' }]);
    vi.advanceTimersByTime(3 * BOOT_BEAT_MS);

    expect(events).toHaveLength(4);
    expect(new Set(events.map((e) => JSON.stringify(e)))).toEqual(
      new Set([JSON.stringify({ phase: 'alive', step: 'start' })])
    );
  });

  it('names the last step reached in every beat after it', () => {
    const { boot, events } = recorded();

    boot.start();
    boot.mark('config loaded');
    expect(events.at(-1)).toEqual({ phase: 'alive', step: 'config loaded' });
    vi.advanceTimersByTime(BOOT_BEAT_MS);

    expect(events.at(-1)).toEqual({ phase: 'alive', step: 'config loaded' });
  });

  it('beats by hand around blocking work, and names the step the longest gap came after', () => {
    const { boot, events, lines } = recorded();

    boot.start();
    vi.advanceTimersByTime(BOOT_BEAT_MS);
    boot.mark('config loaded');
    block(48_100);
    boot.mark('database opened');
    expect(events).toHaveLength(4);
    block(12_000);
    boot.mark('migrations run');
    vi.advanceTimersByTime(2_000);
    boot.ready();

    expect(lines).toEqual([
      '[Boot] ready in 67.1s; longest gap between beats 48.1s (after config loaded)',
    ]);
  });

  it('logs the ready line once and beats no more after it', () => {
    const { boot, events, lines } = recorded();

    boot.start();
    boot.ready();
    boot.ready();
    const beats = events.length;
    vi.advanceTimersByTime(10 * BOOT_BEAT_MS);
    boot.mark('too late');

    expect(lines).toHaveLength(1);
    expect(events).toHaveLength(beats);
  });

  it('stops without the ready line when the start fails', async () => {
    const { boot, events, lines } = recorded();

    boot.start();
    boot.stop();
    vi.advanceTimersByTime(10 * BOOT_BEAT_MS);
    boot.ready();

    expect(events).toEqual([{ phase: 'alive', step: 'start' }]);
    expect(lines).toEqual([]);
    // The CLI's banner waits on this: a failed start never says the app is up.
    await expect(boot.listening).rejects.toThrow('stopped before it was listening');
  });

  it('says it is listening at ready, for the CLI to print its banner after', async () => {
    const { boot } = recorded();

    boot.start();
    boot.ready();

    await expect(boot.listening).resolves.toBeUndefined();
  });

  it('logs the ready line with no hook at all, as in the CLI', () => {
    const lines: string[] = [];
    const boot = createBootProgress({ scope: {}, log: (line) => lines.push(line) });

    boot.start();
    vi.advanceTimersByTime(2 * BOOT_BEAT_MS + 400);
    boot.ready();

    expect(lines).toEqual(['[Boot] ready in 10.4s; longest gap between beats 5.0s (after start)']);
  });

  it('keeps beating, and never throws, when the hook does', () => {
    const { boot, events, lines } = recorded(() => {
      throw new Error('made-up hook failure');
    });

    expect(() => {
      boot.start();
      vi.advanceTimersByTime(2 * BOOT_BEAT_MS);
      boot.ready();
    }).not.toThrow();
    expect(events).toHaveLength(4);
    expect(lines).toHaveLength(1);
  });
});
