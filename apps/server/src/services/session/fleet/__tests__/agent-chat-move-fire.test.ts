/**
 * A move core planned for an agent's chat fires end to end through the real
 * automatic handoff: its account is asked again by core's own rule (never the
 * advisor's ranking), the work goes on in a new chat on that account, the old
 * chat points at it, and the carried chat's record says DorkOS moved it (the
 * space writes the Activity line from it, C6). When the rule no
 * longer offers an account at the fire, nothing moves.
 *
 * Real stores and settings in a temporary folder; the turn port and the
 * account pick are the injected edges.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import { FakeAgentRuntime } from '@dorkos/test-utils';
import type { LimitPlan } from '@dorkos/shared/schemas';
import { initConfigManager } from '../../../core/config-manager.js';
import { runtimeRegistry } from '../../../core/runtime-registry.js';
import type { ComputerRecord } from '@dorkos/shared/computer-records';
import { setRecordSinkSlot } from '../../../core/record-producer/record-producer.js';
import { SessionLimitStore, setSessionLimitStore } from '../session-limit-store.js';
import { readStoredLimit } from '../limit-plans.js';
import { AGENT_MOVE_DELAY_MS, installAgentLimitMoves, sweepAgentLimits } from '../auto-handoff.js';
import { installContinueService } from '../continue-service.js';
// Hands the computer a room seat's required launch, as each boot does.
import '../../../rooms/reseat/required-launch-store.js';

const NOW = new Date('2026-11-10T12:00:00.000Z');
const SINCE = '2026-11-10T11:59:00.000Z';

let home: string;
let stops: (() => void)[] = [];
let target: string | null;
const pickTarget = vi.fn(async () => target);
const handOver = vi.fn(async () => ({
  kind: 'handed' as const,
  runId: 'run-1',
  receipt: { canonicalId: 'moved-1' },
}));
const records: ComputerRecord[] = [];

function planOf(id: string): LimitPlan | undefined {
  return readStoredLimit(id)?.limit.plan;
}

beforeEach(async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
  vi.setSystemTime(NOW);
  home = mkdtempSync(join(tmpdir(), 'agent-chat-move-'));
  initConfigManager(home);
  const db = createTestDb();
  const store = new SessionLimitStore(db, () => new Date());
  setSessionLimitStore(store);
  runtimeRegistry.setDb(db);
  runtimeRegistry.register(new FakeAgentRuntime('claude-code') as never);
  target = 'acct-b';
  pickTarget.mockClear();
  handOver.mockClear();
  records.length = 0;
  setRecordSinkSlot({ record: (record) => void records.push(record) });
  await runtimeRegistry.persistSessionRuntime('lead-1', 'claude-code', {
    kind: 'agent-launch',
  } as never);
  store.upsert({
    sessionId: 'lead-1',
    limit: {
      accountId: 'acct-a',
      window: 'seven_day',
      resetsAt: '2026-11-13T01:00:00.000Z',
      since: SINCE,
      plan: { mode: 'ask' },
      scope: 'account',
      state: 'limited',
    },
    scope: 'account',
    accountPath: '/accounts/acct-a',
    cwd: home,
  });
  stops = [
    installContinueService({
      launchDeps: () => ({
        meshCore: undefined,
        roomSessionPlace: undefined,
        turns: {
          handOver: handOver as never,
          port: () => ({ withdraw: () => false, get: () => undefined, watch: () => () => {} }),
        },
      }),
    }),
    installAgentLimitMoves({ pickTarget }),
  ];
});

afterEach(() => {
  for (const stop of stops) stop();
  setSessionLimitStore(undefined);
  setRecordSinkSlot(undefined);
  vi.useRealTimers();
  rmSync(home, { recursive: true, force: true });
});

describe('a move core planned for an agent chat, when it fires', () => {
  it('goes on in a new chat on the account core’s rule picks, and DorkOS is credited', async () => {
    await sweepAgentLimits();
    expect(planOf('lead-1')).toMatchObject({ mode: 'auto', target: 'acct-b' });
    await vi.advanceTimersByTimeAsync(AGENT_MOVE_DELAY_MS);
    await vi.waitFor(() =>
      expect(planOf('lead-1')).toEqual({
        mode: 'continued',
        sessionId: 'moved-1',
        accountId: 'acct-b',
      })
    );
    // Asked again at the fire, by its own rule.
    expect(pickTarget).toHaveBeenCalledTimes(2);
    expect(handOver).toHaveBeenCalledWith(
      expect.objectContaining({ accountHint: 'acct-b', unattended: true })
    );
    await vi.waitFor(() =>
      expect(records).toContainEqual(
        expect.objectContaining({ kind: 'chat_carried_over', by: 'dorkos', chatId: 'lead-1' })
      )
    );
  });

  it('moves nothing when the rule no longer offers an account at the fire', async () => {
    await sweepAgentLimits();
    expect(planOf('lead-1')?.mode).toBe('auto');
    // A person closed the account to agents during the countdown.
    target = null;
    await vi.advanceTimersByTimeAsync(AGENT_MOVE_DELAY_MS);
    await vi.waitFor(() => expect(planOf('lead-1')).toEqual({ mode: 'ask' }));
    expect(handOver).not.toHaveBeenCalled();
  });
});
