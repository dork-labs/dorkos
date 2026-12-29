/**
 * The asks port over the wire, on the computer (spec `space-computer-contract`
 * §5.7, §7.4 and D5; step W14): refused at once with the home away, sent again
 * under the same id after a drop, and timed out past its deadline.
 */
import { describe, expect, it } from 'vitest';
import type { AskRequest } from '@dorkos/shared/computer-asks';
import type { RelayError } from '@dorkos/shared/session-relay';
import type { AsksRaiseCall } from '@dorkos/shared/wire/records';
import { wireComputerAsks, WIRE_ASK_DEADLINE_MS, type WireAsksDeps } from '../asks-client.js';

const ask = { kind: 'repo_config', request: {} } as unknown as AskRequest;
const OFFLINE: RelayError = { status: 503, code: 'internal', message: 'not connected' };

describe('the asks port over the wire', () => {
  it('refuses at once while the home is away', async () => {
    const sent: AsksRaiseCall[] = [];
    const asks = wireComputerAsks({
      connected: () => false,
      call: async (c) => (sent.push(c), { ok: true, body: { outcome: 'granted' } }),
    });
    expect(await asks.raise(ask)).toEqual({ outcome: 'unwired' });
    expect(sent).toHaveLength(0);
  });

  it('sends the same id again after a drop, and takes the one answer', async () => {
    const sent: AsksRaiseCall[] = [];
    let up = true;
    let checks = 0;
    const asks = wireComputerAsks({
      // Down when the first call fails, back on the second look.
      connected: () => up || (checks += 1) > 1,
      retryMs: 1,
      call: async (c) => {
        sent.push(c);
        if (sent.length === 1) {
          up = false;
          return { ok: false, error: OFFLINE };
        }
        return { ok: true, body: { outcome: 'granted' } };
      },
    });
    expect(await asks.raise(ask)).toEqual({ outcome: 'granted' });
    expect(sent.map((c) => c.id)).toEqual([sent[0]!.id, sent[0]!.id]);
  });

  it('ends an ask the home failed while still connected, asking once', async () => {
    const sent: AsksRaiseCall[] = [];
    const asks = wireComputerAsks({
      connected: () => true,
      retryMs: 1,
      call: async (c) => (sent.push(c), { ok: false, error: OFFLINE }),
    });
    expect(await asks.raise(ask)).toEqual({ outcome: 'unknown' });
    expect(sent).toHaveLength(1);
  });

  it('stops waiting once this computer closed the link', async () => {
    let up = true;
    const asks = wireComputerAsks({
      connected: () => up,
      closed: () => !up,
      retryMs: 60_000,
      call: async () => {
        up = false;
        return { ok: false, error: OFFLINE };
      },
    });
    expect(await asks.raise(ask)).toEqual({ outcome: 'unwired' });
  });

  it('times out when the home never comes back', async () => {
    let clock = 0;
    let up = true;
    const deps: WireAsksDeps = {
      connected: () => up,
      retryMs: 1,
      now: () => clock,
      call: async () => {
        up = false;
        clock += WIRE_ASK_DEADLINE_MS + 1;
        return { ok: false, error: OFFLINE };
      },
    };
    expect(await wireComputerAsks(deps).raise(ask)).toEqual({ outcome: 'timed_out' });
  });

  it('decides nothing when the home cannot take asks', async () => {
    const asks = wireComputerAsks({
      connected: () => true,
      call: async () => ({
        ok: false,
        error: { status: 501, code: 'needs_update', message: 'no', feature: 'asks.raise' },
      }),
    });
    expect(await asks.raise(ask)).toEqual({ outcome: 'unwired' });
  });
});
