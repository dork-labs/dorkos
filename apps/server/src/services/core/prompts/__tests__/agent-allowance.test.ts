/**
 * `shouldAsk` for `connector.write.agent-allowance` (DOR-5645, A2b): a Linear write by an agent a
 * person let change issues there unasked skips the card only with a live yes, an allowed team, a
 * covered operation, room under the cap, and a turn whose chain somebody on the team started.
 * Anything else asks. Also the DorkOS gate path, through `resolveCallPermission`.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { resolveCallPermission } from '../../capabilities/permission-enforcement.js';
import { resetChosenTurns } from '../../turn-power/full-autonomy.js';
import { resetLiveOutsiderTurns } from '../../turn-power/live-outsider-turns.js';
import { markRunningTurnOutsider, recordTurnLevels } from '../../turn-power/turn-levels.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../agent-identity/__tests__/agent-home-fixture.js';
import { connectorWriteAnswer, setShouldAskActivity, shouldAsk } from '../should-ask.js';
import {
  resetAllowanceLines,
  setAllowanceChainOrigin,
  type AgentAllowanceFacts,
  type AgentAllowanceGateFacts,
  type AllowanceChainOrigin,
} from '../agent-allowance.js';

const KIND = 'connector.write.agent-allowance';
const WREN = { agentPath: '/agents/wren', displayName: 'Wren', createdAt: '2026-12-04T12:00:00Z' };
const TEAM = 'team-aurora';
const OTHER_TEAM = 'team-borealis';

let counter = 0;
const fresh = () => `allowance-${(counter += 1)}`;
const lines: { eventType: string; summary: string; metadata?: Record<string, unknown> }[] = [];
const origins = new Map<string, AllowanceChainOrigin>();

/** A covered create in an allowed team, by an agent with a live yes, from `sessionId`. */
function facts(
  sessionId: string,
  allowance: Partial<AgentAllowanceGateFacts> = {}
): AgentAllowanceFacts {
  return {
    action: { id: 'connectors.execute_write' },
    identity: WREN,
    allowance: {
      toolkit: 'linear',
      slug: 'LINEAR_CREATE_LINEAR_ISSUE',
      classification: 'write',
      allowedTeams: [TEAM],
      touchedTeams: [TEAM],
      writesLastHour: 0,
      connectionId: 'connection-tracker',
      agentId: 'agent-wren',
      sessionId,
      digest: `digest-${sessionId}`,
      ...allowance,
    },
  };
}

/** A chat the team started. */
function teamChat(): string {
  const chat = fresh();
  origins.set(chat, 'team');
  return chat;
}

/** A chat the team started, whose clean turn this process recorded: the one that can pass. */
async function recordedTeamChat(): Promise<string> {
  const chat = teamChat();
  await cleanTurn(chat);
  return chat;
}

beforeEach(() => {
  lines.length = 0;
  origins.clear();
  resetAllowanceLines();
  setAllowanceChainOrigin((sessionId) => origins.get(sessionId) ?? 'unknown');
  setShouldAskActivity({
    emit: async (event) => {
      lines.push(event as (typeof lines)[number]);
    },
  });
});
afterEach(() => {
  setShouldAskActivity(undefined);
  setAllowanceChainOrigin(() => 'unknown');
});

describe('shouldAsk: connector.write.agent-allowance', () => {
  // Case 1.
  it('allows a covered write in an allowed team, with one Activity line', async () => {
    const chat = await recordedTeamChat();
    expect(shouldAsk(KIND, facts(chat))).toEqual({ decision: 'allow', why: 'allowed' });
    expect(lines).toEqual([
      expect.objectContaining({
        eventType: 'agent.allowance_write',
        summary: 'Wren changed something in Linear without asking, as you allowed',
      }),
    ]);
  });

  // Both gates decide one call: Claude Code's first, then DorkOS's, which writes no second line.
  it('writes one line when both gates allow the same call', async () => {
    const chat = await recordedTeamChat();
    shouldAsk(KIND, { ...facts(chat), gate: 'runtime' });
    shouldAsk(KIND, facts(chat));
    expect(lines).toHaveLength(1);
  });

  // Two separate identical calls (the same comment twice) are two changes: two lines.
  it('writes a line for each of two identical calls', async () => {
    const chat = await recordedTeamChat();
    for (let n = 0; n < 2; n += 1) {
      shouldAsk(KIND, { ...facts(chat), gate: 'runtime' });
      shouldAsk(KIND, facts(chat));
    }
    shouldAsk(KIND, facts(chat));
    expect(lines).toHaveLength(3);
  });

  // Case 2.
  it.each<[string, AllowanceChainOrigin | undefined]>([
    ['unknown (nothing recorded)', undefined],
    ['unknown', 'unknown'],
    ['stranger', 'stranger'],
  ])('asks when the chain origin is %s', (_label, origin) => {
    const chat = fresh();
    if (origin) origins.set(chat, origin);
    expect(shouldAsk(KIND, facts(chat))).toEqual({ decision: 'ask', why: 'not-team-origin' });
    expect(lines).toEqual([]);
  });

  it('asks with the default reader, which answers unknown for every chat', () => {
    setAllowanceChainOrigin(() => 'unknown');
    expect(shouldAsk(KIND, facts(teamChat())).decision).toBe('ask');
  });

  it('asks when the binding names no chat', () => {
    expect(shouldAsk(KIND, facts(teamChat(), { sessionId: undefined })).why).toBe(
      'not-team-origin'
    );
  });

  // Case 3 and case 9: no yes, a yes lifted, or no agent the binding names.
  it.each<[string, Partial<AgentAllowanceGateFacts>]>([
    ['there is no yes (or it was lifted)', { allowedTeams: undefined }],
    ['the yes names no team', { allowedTeams: [] }],
    ['the binding names no agent', { agentId: undefined }],
  ])('asks when %s', (_label, change) => {
    expect(shouldAsk(KIND, facts(teamChat(), change))).toEqual({
      decision: 'ask',
      why: 'no-allowance',
    });
  });

  // Case 4.
  it('asks for a team the yes does not name', () => {
    expect(shouldAsk(KIND, facts(teamChat(), { touchedTeams: [OTHER_TEAM] })).why).toBe(
      'team-not-allowed'
    );
  });

  it('asks for a move into a team the yes does not name', () => {
    expect(shouldAsk(KIND, facts(teamChat(), { touchedTeams: [TEAM, OTHER_TEAM] })).why).toBe(
      'team-not-allowed'
    );
  });

  it('compares team ids exactly', () => {
    expect(shouldAsk(KIND, facts(teamChat(), { touchedTeams: ['TEAM-AURORA'] })).why).toBe(
      'team-not-allowed'
    );
  });

  // Case 5: the pre-read failed, so the preflight could not tell the team.
  it.each([undefined, []])('asks when the touched teams are %j', (touchedTeams) => {
    expect(shouldAsk(KIND, facts(teamChat(), { touchedTeams })).why).toBe('team-unknown');
  });

  // Case 6.
  it.each([
    'LINEAR_RUN_QUERY_OR_MUTATION',
    'LINEAR_CREATE_WEBHOOK',
    'LINEAR_CREATE_PROJECT',
    'LINEAR_UPDATE_TEAM',
    'LINEAR_DELETE_LINEAR_ISSUE',
    'LINEAR_REMOVE_ISSUE_LABEL',
    'LINEAR_ARCHIVE_ISSUE',
  ])('asks for %s, which no allowance covers', (slug) => {
    expect(shouldAsk(KIND, facts(teamChat(), { slug }))).toEqual({
      decision: 'ask',
      why: 'not-covered',
    });
  });

  it('matches operation names exactly', () => {
    expect(shouldAsk(KIND, facts(teamChat(), { slug: 'linear_create_linear_issue' })).why).toBe(
      'not-covered'
    );
  });

  it('asks for a destructive action', () => {
    expect(shouldAsk(KIND, facts(teamChat(), { classification: 'destructive' })).why).toBe(
      'wrong-class'
    );
  });

  it('asks for another action than the write or destructive tool', () => {
    const call = { ...facts(teamChat()), action: { id: 'connectors.execute_read' } };
    expect(shouldAsk(KIND, call).why).toBe('not-this-kind');
  });

  it('asks for a covered write sent through the destructive tool', () => {
    const call = { ...facts(teamChat()), action: { id: 'connectors.execute_destructive' } };
    expect(shouldAsk(KIND, call).why).toBe('wrong-class');
  });

  // Case 7.
  // The connector loopback passes no identity: a chat with no recorded turn of its own would read
  // as unmarked through no agent at all, so it must pass the same-connection test instead.
  it('asks for a team chat this process recorded no turn for, with no identity', () => {
    const { identity: _none, ...bare } = facts(teamChat());
    expect(shouldAsk(KIND, bare).why).toBe('marked-elsewhere');
  });

  it('allows the 30th write in the hour', async () => {
    const chat = await recordedTeamChat();
    expect(shouldAsk(KIND, facts(chat, { writesLastHour: 29 })).decision).toBe('allow');
  });

  // Over the cap the preflight reads no team, so the cap is decided before the teams.
  it('asks for the 31st write in the hour, and says why', () => {
    const over = { writesLastHour: 30, touchedTeams: undefined };
    expect(shouldAsk(KIND, facts(teamChat(), over))).toEqual({ decision: 'ask', why: 'over-cap' });
    expect(lines).toEqual([
      expect.objectContaining({
        summary: 'Wren reached its limit of 30 Linear changes an hour, so it asks',
        metadata: expect.objectContaining({ reason: 'over-cap' }),
      }),
    ]);
  });

  // A2c: an archive, through the destructive tool, under its own cap.
  const archive = (chat: string, change: Partial<AgentAllowanceGateFacts> = {}) => ({
    ...facts(chat, { slug: 'LINEAR_ARCHIVE_ISSUE', classification: 'destructive', ...change }),
    action: { id: 'connectors.execute_destructive' },
  });

  it('allows a covered archive, with its own line', async () => {
    const chat = await recordedTeamChat();
    expect(shouldAsk(KIND, archive(chat))).toEqual({ decision: 'allow', why: 'allowed' });
    expect(lines).toEqual([
      expect.objectContaining({
        summary: 'Wren is archiving a Linear issue without asking, as you allowed',
      }),
    ]);
  });

  it.each<[string, Partial<AgentAllowanceGateFacts>, string]>([
    ['a hard delete', { slug: 'LINEAR_DELETE_LINEAR_ISSUE' }, 'not-covered'],
    ['a project archive', { slug: 'LINEAR_ARCHIVE_PROJECT' }, 'not-covered'],
    ['an archive stored as a write', { classification: 'write' }, 'wrong-class'],
    ['an archive in another team', { touchedTeams: [OTHER_TEAM] }, 'team-not-allowed'],
  ])('asks for %s through the destructive tool', (_label, change, why) => {
    expect(shouldAsk(KIND, archive(teamChat(), change)).why).toBe(why);
  });

  it('asks for an archive sent through the write tool', () => {
    const call = { ...archive(teamChat()), action: { id: 'connectors.execute_write' } };
    expect(shouldAsk(KIND, call).why).toBe('wrong-class');
  });

  it('allows the 10th archive in the hour and asks for the 11th, saying why', async () => {
    const chat = await recordedTeamChat();
    expect(shouldAsk(KIND, archive(chat, { writesLastHour: 9 })).decision).toBe('allow');
    lines.length = 0;
    expect(shouldAsk(KIND, archive(teamChat(), { writesLastHour: 10 })).why).toBe('over-cap');
    expect(lines).toEqual([
      expect.objectContaining({
        summary: 'Wren reached its limit of 10 Linear archives an hour, so it asks',
      }),
    ]);
  });

  // Case 10: the app check lives in the decider too, whatever the rest says.
  it('asks for an app other than Linear', () => {
    expect(shouldAsk(KIND, facts(teamChat(), { toolkit: 'gmail' })).why).toBe('unsupported-app');
    expect(lines).toEqual([]);
  });

  it('asks when the preflight read no allowance facts', () => {
    const { allowance: _none, ...call } = facts(teamChat());
    expect(shouldAsk(KIND, call)).toEqual({ decision: 'ask', why: 'no-allowance-facts' });
  });
});

/** Run one turn on `sessionId`, below Full, through the real turn recorder. */
async function cleanTurn(sessionId: string) {
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => 'acceptEdits'
  );
  for await (const _event of runtime.sendMessage(sessionId, 'hi')) {
    // drain
  }
}

describe('the DorkOS gate (resolveCallPermission)', () => {
  beforeEach(() => {
    resetLiveOutsiderTurns();
    resetChosenTurns();
    registerTestHomes([WREN.agentPath]);
  });
  afterEach(() => {
    resetLiveOutsiderTurns();
    resetChosenTurns();
    clearTestHomes();
  });

  /** A marked turn: it read a room post, so a write would card. */
  async function markedTeamChat() {
    const chat = teamChat();
    await cleanTurn(chat);
    // A read of the same Linear connection, the one mark the allowance lets through.
    markRunningTurnOutsider(chat, WREN.agentPath, {
      kind: 'connector',
      connectionId: 'connection-tracker',
    });
    return chat;
  }

  const call = (chat: string, allowance: Partial<AgentAllowanceGateFacts> = {}) => ({
    action: { id: 'connectors.execute_write', tier: 'act' as const, area: null },
    identity: WREN,
    sessionId: chat,
    allowance: facts(chat, allowance).allowance,
  });

  it('lets a covered write in a marked turn through, with the line', async () => {
    const chat = await markedTeamChat();
    expect(await resolveCallPermission(call(chat))).toBeNull();
    expect(lines).toEqual([expect.objectContaining({ eventType: 'agent.allowance_write' })]);
  });

  it('keeps the card in a marked turn when the allowance does not cover it', async () => {
    const chat = await markedTeamChat();
    expect(
      await resolveCallPermission(call(chat, { slug: 'LINEAR_CREATE_WEBHOOK' }))
    ).toMatchObject({ state: 'ask', forOutsideWords: true });
    expect(lines).toEqual([]);
  });

  // An archive is decided at its cancel window. On the card path the tier decides (it cards), and
  // the connector answer never lets an archive through or writes its line.
  it('never lets an archive past the card path, even one the yes covers', async () => {
    const chat = await markedTeamChat();
    const facts = call(chat, { slug: 'LINEAR_ARCHIVE_ISSUE', classification: 'destructive' });
    const archive = {
      ...facts,
      action: { id: 'connectors.execute_destructive', tier: 'destructive' as const, area: null },
    };
    expect(await resolveCallPermission(archive)).toBeNull();
    expect(connectorWriteAnswer(archive)).toBe('ask');
    expect(lines).toEqual([]);
  });

  it('keeps the card in a marked turn a stranger started', async () => {
    const chat = await markedTeamChat();
    origins.set(chat, 'stranger');
    expect(await resolveCallPermission(call(chat))).toMatchObject({ state: 'ask' });
  });
});
