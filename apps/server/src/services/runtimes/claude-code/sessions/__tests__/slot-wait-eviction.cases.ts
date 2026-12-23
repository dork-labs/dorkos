import { SLOT_WAIT_STATUS } from '@dorkos/shared/schemas';
import type { StreamEvent } from '@dorkos/shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSIONS } from '../../../../../config/constants.js';
import type { ClaudeCodeRuntime } from '../../claude-code-runtime.js';
import type { FakeCli } from './fake-persistent-cli.js';

interface SlotWaitFixture {
  cli: FakeCli;
  runtime: ClaudeCodeRuntime;
  cwd: string;
  /** How long a turn waits for a warm slot; the suite's mock reads it per dispatch. */
  slotWait: { ms: number };
}

/**
 * A turn waiting in line for a warm slot outlives the idle sweep (DOR-4724).
 *
 * The wait runs up to `SESSIONS.WARM_SLOT_WAIT_MS` (45 min) and the sweep drops
 * a record idle for `SESSIONS.TIMEOUT_MS` (30 min). The sweep did not count a
 * queued turn as work, so it dropped the record under the wait: the turn was
 * refused as "left the registry while it waited for a warm slot", a spin-off
 * reported "never started", and its first message was lost. Driven through
 * `sendMessage` on a one-slot pool, because the bug is between two layers.
 */
export function slotWaitEvictionCases(
  fixture: () => SlotWaitFixture,
  setOptIn: (enabled: boolean) => void,
  nextSession: () => string,
  turn: (sessionId: string, content?: string) => Promise<StreamEvent[]>
): void {
  describe('a turn waiting for a warm slot outlives the idle sweep (DOR-4724)', () => {
    beforeEach(() => {
      setOptIn(true);
      fixture().slotWait.ms = 60_000;
    });
    afterEach(() => {
      fixture().slotWait.ms = 0;
    });

    it('starts later with its own message, never refused', async () => {
      const { cli, runtime, cwd } = fixture();
      // The one warm slot is held by a turn that keeps working.
      const busy = nextSession();
      cli.nextSdkSessionId = busy;
      await turn(busy);
      const holder = cli.latest!;
      holder.goSilent();
      const holding = turn(busy, 'keep working');
      await vi.waitFor(() => expect(holder.received).toHaveLength(2));

      const waiter = nextSession();
      cli.nextSdkSessionId = waiter;
      const events: StreamEvent[] = [];
      const waiting = (async () => {
        for await (const e of runtime.sendMessage(waiter, 'WAITER first message', { cwd })) {
          events.push(e);
        }
      })();
      await vi.waitFor(() =>
        expect(
          events.some(
            (e) =>
              e.type === 'system_status' &&
              (e.data as { status?: string }).status === SLOT_WAIT_STATUS
          )
        ).toBe(true)
      );

      // Half an hour in line: the sweep runs while the turn still waits.
      const now = Date.now();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now + SESSIONS.TIMEOUT_MS + 60_000);
      try {
        runtime.checkSessionHealth();
      } finally {
        clock.mockRestore();
      }
      expect(runtime.hasSession(waiter)).toBe(true);

      // The slot comes free; the waiting turn takes it and runs.
      holder.answer(holder.received.at(-1));
      await holding;
      await vi.waitFor(() => expect(cli.launches).toBe(2));
      const launched = cli.latest!;
      await waiting;

      expect(JSON.stringify(launched.inbox)).toContain('WAITER first message');
      expect(events.filter((e) => e.type === 'error')).toEqual([]);
      expect(events.some((e) => e.type === 'done')).toBe(true);
    });
  });
}
