/**
 * `accounts_usage_breakdown` over a made-up account (DOR-3590): which span it
 * reads, what a reader who may not read a chat is shown, and its refusals.
 * The reach and the usage store are fakes at the edge; the roll-up is real.
 */
import { describe, expect, it, vi } from 'vitest';
import type { AccountUsage } from '@dorkos/shared/account-usage';
import { CapabilityToolError } from '../../../capabilities/capability-definition.js';
import type { CapabilityInvocationContext } from '../../../capabilities/index.js';
import type { AgentToolDeps } from '../../../agent-tool-kit/agent-tool-kit.js';
import { runAccountsUsageBreakdown, type UsageBreakdownReach } from '../usage-breakdown-tool.js';

const NOW = new Date('2026-12-01T15:00:00.000Z');
const PARENT = '33333333-3333-4333-8333-333333333333';
const SPIN = '44444444-4444-4444-8444-444444444444';
const OWN = '55555555-5555-4555-8555-555555555555';

const usage = {
  runtime: 'claude-code',
  accountId: 'side-account',
  path: '/made-up/side-account',
  label: 'Side',
  windows: [
    {
      key: 'five_hour',
      usedPct: 40,
      resetsAt: '2026-12-01T17:00:00.000Z',
      expired: false,
    },
  ],
} as unknown as AccountUsage;

function harness(over: Partial<UsageBreakdownReach> = {}) {
  const reach: UsageBreakdownReach = {
    transcriptTokens: vi.fn(
      async () =>
        new Map([
          [SPIN, { input: 0, output: 10, cacheRead: 0, cacheWrite: 0 }],
          [OWN, { input: 0, output: 30, cacheRead: 0, cacheWrite: 0 }],
        ])
    ),
    startersOf: (ids) => new Map(ids.includes(SPIN) ? [[SPIN, PARENT]] : []),
    agentPathsOf: () => new Map([[PARENT, '/work/builder']]),
    readableBy: (_context, ids) => new Set(ids.filter((id) => id !== OWN)),
    titleOf: vi.fn(async (id: string) => (id === PARENT ? 'Build the sign-up page' : 'Private')),
    holdsOutsideText: () => true,
    markOutside: vi.fn(),
    ...over,
  };
  const tools = {
    coreReach: {
      usageBreakdown: reach,
      accountUsageStore: () => ({
        peek: (_runtime: string, ids: readonly string[]) =>
          ids[0] === 'side-account' ? [usage] : [],
      }),
      turnReadOutsideWords: () => false,
      markedTurnRunsAtFull: () => false,
    },
    meshCore: {
      listWithPaths: () => [{ id: 'agent-builder', name: 'Builder', projectPath: '/work/builder' }],
    },
  } as unknown as AgentToolDeps;
  return { reach, tools };
}

const AGENT_CALL = { mcpServer: 'in-session' } as CapabilityInvocationContext;

describe('accounts_usage_breakdown', () => {
  it('reads from the start of the current window, and lists a chat the caller may not read without its title', async () => {
    const { reach, tools } = harness();

    const answer = await runAccountsUsageBreakdown(
      tools,
      { account: 'side-account', window: 'five_hour' },
      AGENT_CALL,
      undefined,
      NOW
    );

    // The window resets at 17:00, so it began at 12:00.
    expect(reach.transcriptTokens).toHaveBeenCalledWith(
      '/made-up/side-account',
      new Date('2026-12-01T12:00:00.000Z'),
      NOW
    );
    expect(answer.window).toMatchObject({ from: '2026-12-01T12:00:00.000Z', usedPct: 40 });
    expect(answer.chats).toEqual([
      expect.objectContaining({
        chatId: null,
        private: true,
        title: null,
        link: null,
        sharePct: 30,
      }),
      expect.objectContaining({
        chatId: PARENT,
        title: 'Build the sign-up page',
        agentId: 'agent-builder',
        spinOffs: 1,
        sharePct: 10,
      }),
    ]);
    expect(answer.chats[1]!.link).toContain(PARENT);
    expect(reach.titleOf).toHaveBeenCalledTimes(1);
    // A listed title may quote outside words, so the calling turn is marked.
    expect(reach.markOutside).toHaveBeenCalledWith(AGENT_CALL);
  });

  it('counts the last week when the weekly window has no reading, and gives no shares', async () => {
    const { reach, tools } = harness();

    const answer = await runAccountsUsageBreakdown(
      tools,
      { account: 'side-account', window: 'seven_day' },
      undefined,
      undefined,
      NOW
    );

    expect(answer.window.from).toBe('2026-11-24T15:00:00.000Z');
    expect(answer.agents.every((row) => row.sharePct === null)).toBe(true);
    expect(reach.markOutside).not.toHaveBeenCalled();
  });

  it('refuses an account it does not know, and a call with nothing wired', async () => {
    const { tools } = harness();
    const call = (deps: AgentToolDeps) =>
      runAccountsUsageBreakdown(
        deps,
        { account: 'no-such-account', window: 'five_hour' },
        undefined
      );

    await expect(call(tools)).rejects.toMatchObject({
      payload: { code: 'ACCOUNT_NOT_FOUND' },
    });
    await expect(call({} as AgentToolDeps)).rejects.toBeInstanceOf(CapabilityToolError);
  });
});
