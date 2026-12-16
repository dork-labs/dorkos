/**
 * The home's forwarding runtimes for its computers (spec
 * `space-computer-contract` §6.2, step W8): made only for a runtime its
 * computer reported, let go when the computer is unlinked, and a dropped
 * connection fails every read still waiting for a place, at once.
 */
import { describe, expect, it } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { RelayError } from '@dorkos/shared/session-relay';
import { REMOTE_MAX_OPEN_READS } from '@dorkos/shared/wire/reads';
import { SessionLockManager } from '../../../../session/session-lock.js';
import type { HubComputerConnection } from '../../computer-connection.js';
import type { HomeComputers } from '../../computer-status/home-computers.js';
import { RELAY_COMPUTER_OFFLINE } from '../../relay-call-errors.js';
import type { ForwardingRuntime, ForwardingRuntimeDeps } from '../forwarding-runtime.js';
import { ForwardingRuntimes } from '../forwarding-runtimes.js';

const HOST = '01KJXYKJYW4N8QGQ5W4GB6YH05';
const BOOT = '01KJXYKJYW4N8QGQ5W4GB6YB00';
const CHAT = '3f1c2b7a-8d4e-4f6a-9b0c-1d2e3f4a5b6c';
const RUN = '01KJXYKJYW4N8QGQ5W4GB6YR00';

/** A home whose one computer reports `runtimes`, and a connection that never answers a read. */
function home(runtimes: string[]) {
  let onReport: ((computerId: string) => void) | null = null;
  const report = {
    bootId: BOOT,
    statusId: BOOT,
    runs: {
      runtimes: runtimes.map((type) => ({ type })),
      chats: [],
      held: [] as { runId: string }[],
      asks: [] as { runId: string; askId: string }[],
    },
  };
  const stub = {
    onReport: (listener: (computerId: string) => void) => (onReport = listener),
    reports: { latest: () => report },
    present: () => true,
    clock: { steady: () => 0, wall: () => 0 },
  } as unknown as HomeComputers<HubComputerConnection>;
  // Each read it opens stays open: only the drop can end what waits behind them.
  const connection = {
    connected: true,
    agreedFeatures: ['session.etag'],
    openRead: () => () => undefined,
  } as unknown as HubComputerConnection;
  const registered = new Map<string, AgentRuntime>();
  const forwarding = new ForwardingRuntimes(stub, () => connection);
  forwarding.wire({
    register: (runtime) => registered.set(runtime.type, runtime),
    unregister: (type) => registered.delete(type),
    locks: () => new SessionLockManager(),
    boundTo: () => null,
    isDorkosTool: () => false,
  });
  forwarding.know({
    computerId: 'computer-1',
    hostId: `dork:host:${HOST}`,
    computerName: 'Cedar box',
  });
  return { forwarding, registered, status: report, report: () => onReport?.('computer-1') };
}

describe('the home’s forwarding runtimes', () => {
  it('makes one only for a runtime the computer reported, never for a made-up type (S3)', () => {
    const { forwarding, registered } = home(['claude-code']);
    forwarding.resolve(`remote:${HOST}:codex`);
    forwarding.resolve(`remote:${HOST}:Not A Type`);
    forwarding.resolve('remote:01KJXYKJYW4N8QGQ5W4GB6YH99:claude-code');
    expect([...registered.keys()]).toEqual([]);
    forwarding.resolve(`remote:${HOST}:claude-code`);
    expect([...registered.keys()]).toEqual([`remote:${HOST}:claude-code`]);
  });

  it('lets an unlinked computer’s runtimes go', () => {
    const { forwarding, registered, report } = home(['claude-code', 'codex']);
    report();
    expect(registered.size).toBe(2);
    forwarding.forget('computer-1');
    expect(registered.size).toBe(0);
  });

  it('fails every waiting read at once when the connection drops, leaving the open ones open (S4)', async () => {
    const { forwarding, registered, report } = home(['claude-code']);
    report();
    const runtime = registered.get(`remote:${HOST}:claude-code`) as ForwardingRuntime;
    const settled: string[] = [];
    for (let n = 0; n < REMOTE_MAX_OPEN_READS + 2; n += 1) {
      void runtime.getSessionETag('/x', CHAT).then(
        () => settled.push(`${n} answered`),
        (error: { wire?: RelayError }) =>
          settled.push(`${n} ${error.wire === RELAY_COMPUTER_OFFLINE ? 'offline' : 'other'}`)
      );
    }
    await new Promise((resolve) => setImmediate(resolve));

    forwarding.dropped('computer-1');
    await new Promise((resolve) => setImmediate(resolve));

    expect(settled.sort()).toEqual([
      `${REMOTE_MAX_OPEN_READS} offline`,
      `${REMOTE_MAX_OPEN_READS + 1} offline`,
    ]);
  });

  it('makes a native card from an ask its runtime offered and its status lists, and lets it go with the computer', () => {
    const { forwarding, registered, status, report } = home(['claude-code']);
    report();
    const runtime = registered.get(`remote:${HOST}:claude-code`) as ForwardingRuntime;
    const { deps } = runtime as unknown as { deps: ForwardingRuntimeDeps };
    deps.offerAsk({ type: 'approval_required', id: 'ask-1', toolName: 'Bash', input: '{}' });
    status.runs.held = [{ runId: RUN }];
    status.runs.asks = [{ runId: RUN, askId: 'ask-1' }];
    report();
    const key = { hostId: HOST, bootId: BOOT, runId: RUN, askId: 'ask-1' };
    expect(forwarding.nativeCards.card(key)).toMatchObject({
      label: 'Cedar box · Claude Code',
      expired: false,
    });
    forwarding.forget('computer-1');
    expect(forwarding.nativeCards.card(key)).toBeUndefined();
  });

  it('makes no native card before startup hands in the DorkOS-tool check', () => {
    const { forwarding, registered, status, report } = home(['claude-code']);
    report();
    const runtime = registered.get(`remote:${HOST}:claude-code`) as ForwardingRuntime;
    const { deps } = runtime as unknown as { deps: ForwardingRuntimeDeps };
    forwarding.wire(null);
    deps.offerAsk({ type: 'approval_required', id: 'ask-1', toolName: 'Bash', input: '{}' });
    status.runs.held = [{ runId: RUN }];
    status.runs.asks = [{ runId: RUN, askId: 'ask-1' }];
    report();
    expect(
      forwarding.nativeCards.card({ hostId: HOST, bootId: BOOT, runId: RUN, askId: 'ask-1' })
    ).toBeUndefined();
  });
});
