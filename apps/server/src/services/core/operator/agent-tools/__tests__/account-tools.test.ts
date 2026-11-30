import { describe, it, expect, afterEach, vi } from 'vitest';
import type { AccountUsageStore } from '../../../usage/account-usage-store.js';
import { setAccountUsageStore } from '../../../usage/current-usage-store.js';
import { resetAccountProbeState } from '../../../../runtimes/claude-code/accounts/account-probe.js';
import type { AccountUsage } from '@dorkos/shared/account-usage';
import { createCoreToolReach } from '../../../../../startup/agent-tool-reach/core-tool-reach.js';
import {
  ACCOUNTS_PROBE_INPUT,
  runAccountsProbe,
  runAccountsUsage,
  usageAttention,
} from '../account-tools.js';
import type { AgentToolDeps } from '../../../agent-tool-kit/agent-tool-kit.js';

/** The tool deps boot hands the account tools: the live reach. */
const deps = { coreReach: createCoreToolReach() } as unknown as AgentToolDeps;

describe('accounts_usage', () => {
  afterEach(() => setAccountUsageStore(undefined));

  it("returns every runtime's accounts as structured content", async () => {
    const accounts = [{ runtime: 'claude-code', accountId: 'default' }];
    setAccountUsageStore({
      list: vi.fn().mockReturnValue(accounts),
    } as unknown as AccountUsageStore);
    const result = await runAccountsUsage(deps);
    expect('structuredContent' in result && result.structuredContent).toEqual({
      attention: [],
      accounts,
    });
  });

  // DOR-4620. Red when: an unreadable account is left out of `attention`, read as 0%.
  it('puts out accounts first, then unreadable usage with since when, then never-read ones', () => {
    const base = { runtime: 'claude-code' as const, label: null };
    const accounts = [
      { ...base, accountId: 'fresh', state: 'ok' },
      {
        ...base,
        accountId: 'blind',
        state: 'ok',
        unknown: [
          { key: 'seven_day', label: 'Weekly', since: '2026-11-18T03:00:00.000Z' },
          { key: 'five_hour', label: '5-hour window', since: '2026-11-18T01:00:00.000Z' },
        ],
      },
      { ...base, accountId: 'never', state: 'unknown' },
      { ...base, accountId: 'out', state: 'limited' },
      { ...base, accountId: 'high', state: 'warning' },
    ] as unknown as AccountUsage[];
    expect(usageAttention(accounts)).toEqual([
      { ...base, accountId: 'out', reason: 'limited', since: null },
      { ...base, accountId: 'blind', reason: 'usage-unknown', since: '2026-11-18T01:00:00.000Z' },
      { ...base, accountId: 'never', reason: 'never-read', since: null },
    ]);
  });

  it('answers an error before the store is running', async () => {
    const result = await runAccountsUsage(deps);
    expect('isError' in result && result.isError).toBe(true);
  });
});

describe('accounts_probe', () => {
  afterEach(() => {
    setAccountUsageStore(undefined);
    resetAccountProbeState();
  });

  it('is an error for an id nobody registered, and starts nothing', async () => {
    setAccountUsageStore({
      listAccounts: vi.fn().mockReturnValue([]),
    } as unknown as AccountUsageStore);
    const result = await runAccountsProbe(deps, { account: 'nobody' });
    expect('isError' in result && result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('nobody');
  });

  it('answers an error before the store is running', async () => {
    const result = await runAccountsProbe(deps, { account: 'work' });
    expect('isError' in result && result.isError).toBe(true);
  });

  it('is declared with an `account` input', () => {
    expect(Object.keys(ACCOUNTS_PROBE_INPUT)).toEqual(['account']);
  });

  it('refuses both with nothing wired to reach, rather than answering from nothing', async () => {
    const unwired = {} as AgentToolDeps;
    for (const result of [
      await runAccountsUsage(unwired),
      await runAccountsProbe(unwired, { account: 'work' }),
    ]) {
      expect('isError' in result && result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain('ACCOUNTS_UNWIRED');
    }
  });
});
