/**
 * The account tools refuse a marked turn below Full (Security on #3201, DOR-3289):
 * the answer holds account ids, plan, credits and spend. In a chat set to Full
 * autonomy the mark refuses nothing (DOR-3412): the read runs and writes one
 * Activity line.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { marksForTurn } from '../../../turn-power/turn-marks.js';
import { noteRoomTurnWords } from '../../../turn-power/outside-words.js';
import {
  noteChosenTurn,
  resetChosenTurns,
  setMarkedFullActivity,
} from '../../../turn-power/full-autonomy.js';

vi.mock('../../../turn-power/turn-levels.js', () => ({
  // A turn a network sign-in's hold bound.
  marksOf: (sessionId: string | undefined) =>
    sessionId?.startsWith('marked-turn')
      ? marksForTurn({ permissionCeiling: 'runtime-default' })
      : {},
}));
vi.mock('../../../usage/current-usage-store.js', () => ({
  getAccountUsageStore: () => ({ list: () => [{ id: 'acct', plan: 'max' }] }),
}));
vi.mock('../../../../runtimes/claude-code/accounts/account-probe.js', () => ({
  probeAccount: vi.fn(async () => ({ probe: 'ok' })),
  UnknownAccountError: class extends Error {},
  AccountUsageUnavailableError: class extends Error {},
}));

import { runAccountsProbe, runAccountsUsage } from '../account-tools.js';
import { createCoreToolReach } from '../../../../../startup/agent-tool-reach/core-tool-reach.js';

type Result = { isError?: boolean; content: { text: string }[] };
type Handler = (args: Record<string, unknown>, extra: unknown) => Promise<Result>;

/** The tool deps boot hands the account tools: the live reach. */
const deps = { coreReach: createCoreToolReach() } as never;

/** The two tools, as a session with this calling turn runs them (none: the external server). */
function handlersFor(sessionId?: string): { usage: Handler; probe: Handler } {
  const provenance = sessionId ? () => ({ sessionId, agentPath: '/agents/ana' }) : undefined;
  return {
    usage: async () => (await runAccountsUsage(deps, provenance)) as Result,
    probe: async (args) =>
      (await runAccountsProbe(deps, args as { account: string }, provenance)) as Result,
  };
}

const FULL = { asks: 'never', reach: 'everything' } as const;
const ASK_FIRST = { asks: 'always', reach: 'everything' } as const;

const emit = vi.fn(async () => undefined);
beforeEach(() => {
  emit.mockClear();
  setMarkedFullActivity({ emit } as never);
});
afterEach(() => {
  resetChosenTurns();
  setMarkedFullActivity(undefined);
});

describe('the account tools in a marked turn', () => {
  it('refuses both on a turn a hold marked', async () => {
    const { usage, probe } = handlersFor('marked-turn');
    const read = await usage({}, {});
    expect(read.isError).toBe(true);
    expect(read.content[0]!.text).toContain('MARKED_TURN');
    expect((await probe({ account: 'acct' }, {})).isError).toBe(true);
  });

  it('refuses both in a marked chat set below Full, and writes no Activity line', async () => {
    noteChosenTurn('marked-turn-ask', ASK_FIRST as never, false);
    const { usage, probe } = handlersFor('marked-turn-ask');
    expect((await usage({}, {})).content[0]!.text).toContain('MARKED_TURN');
    expect((await probe({ account: 'acct' }, {})).isError).toBe(true);
    expect(emit).not.toHaveBeenCalled();
  });

  it('answers both in a marked chat set to Full, with one Activity line each (DOR-3412)', async () => {
    noteChosenTurn('marked-turn-full', FULL as never, false);
    const { usage, probe } = handlersFor('marked-turn-full');
    const read = await usage({}, {});
    expect(read.isError).toBeFalsy();
    expect(read.content[0]!.text).toContain('acct');
    expect((await probe({ account: 'acct' }, {})).isError).toBeFalsy();
    expect(emit).toHaveBeenCalledTimes(2);
    expect(
      emit.mock.calls.map((c) => (c as unknown as [{ resourceId: string }])[0].resourceId)
    ).toEqual(['accounts_usage', 'accounts_probe']);
    expect((emit.mock.calls[0] as unknown as [Record<string, unknown>])[0]).toMatchObject({
      eventType: 'agent.marked_full_action',
      actorId: '/agents/ana',
      metadata: { sessionId: 'marked-turn-full' },
    });
  });

  it('writes no Activity line for an unmarked turn in a Full chat', async () => {
    noteChosenTurn('own-turn', FULL as never, false);
    const { usage } = handlersFor('own-turn');
    expect((await usage({}, {})).isError).toBeFalsy();
    expect(emit).not.toHaveBeenCalled();
  });

  // DOR-4587: a hop from a chat that read outside words carries the note, not the mark.
  it('refuses both on a turn noted as having read outside words', async () => {
    noteRoomTurnWords('hop-turn', true);
    const { usage, probe } = handlersFor('hop-turn');
    expect((await usage({}, {})).content[0]!.text).toContain('MARKED_TURN');
    expect((await probe({ account: 'acct' }, {})).isError).toBe(true);
    noteRoomTurnWords('hop-turn', false);
  });

  it('answers on an unmarked turn', async () => {
    const { usage, probe } = handlersFor('own-turn');
    expect((await usage({}, {})).isError).toBeFalsy();
    expect((await probe({ account: 'acct' }, {})).isError).toBeFalsy();
  });

  it('answers on the external server, which has no turn', async () => {
    const { usage } = handlersFor();
    expect((await usage({}, {})).isError).toBeFalsy();
  });
});
