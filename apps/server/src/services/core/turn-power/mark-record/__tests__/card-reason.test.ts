/**
 * Why a card a turn's outside text caused asks (spec `fewer-asks` §8.4), through the real turn
 * recorder, the real permission and tier gates and the real approvals store: what each kind of
 * hold says, that a name is only ever one DorkOS can vouch for, and that not knowing says so
 * and never costs the card.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { ApprovalMarkReason } from '@dorkos/shared/approval-schemas';
import type { ReadMarkSource } from '@dorkos/shared/computer-records';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';
import { resetSessionKeys } from '../../../../session/resolution/session-key-registry.js';
import {
  clearTestHomes,
  registerTestHomes,
} from '../../../agent-identity/__tests__/agent-home-fixture.js';
import { gateViewOf } from '../../../capabilities/declarations/gate-action.js';
import {
  initPermissionGate,
  resetPermissionGate,
  resolveCallPermission,
  type CallPermission,
} from '../../../capabilities/permission-enforcement.js';
import {
  enforceCapabilityTier,
  initCapabilityTierGate,
  resetCapabilityTierGate,
} from '../../../capabilities/tier-enforcement.js';
import { eventFanOut } from '../../../event-fan-out.js';
import { composeCapabilityRegistryForDocs } from '../../../self-description/dorkos-registry.js';
import { setContinuationHoldDb } from '../../continuation-hold.js';
import { resetChosenTurns } from '../../full-autonomy.js';
import { resetLiveOutsiderTurns } from '../../live-outsider-turns.js';
import { resetMarkRecord } from '../mark-record.js';
import { noteSwitchRead } from '../switch-reads.js';
import { noteRoomTurnWords } from '../../outside-words.js';
import { markRunningTurnOutsider, recordTurnLevels } from '../../turn-levels.js';
import { ApprovalService } from '../../../approvals/index.js';
import { markReasonOf, setMarkReasonAppNames } from '../card-reason.js';

const AGENT = {
  agentPath: '/agents/wren',
  displayName: 'Wren',
  createdAt: new Date().toISOString(),
};
const UNKNOWN = { kind: 'unknown' };
/** The body claims another app; the store says which one the connection is. */
const TRACKER: ReadMarkSource = {
  kind: 'connector',
  connectionId: 'conn-tracker',
  toolkit: 'mail',
};
const site = (host: string): ReadMarkSource => ({ kind: 'web', host, soleHost: true });

let approvals: ApprovalService;
let chats = 0;

/** One turn on a fresh chat, below Full, through the real turn recorder, then what it read. */
async function turn(opts: Partial<MessageOpts> = {}, reads: ReadMarkSource[] = []) {
  const chat = `mark-reason-${++chats}`;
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
  for await (const _event of runtime.sendMessage(chat, 'hi', { cwd: AGENT.agentPath, ...opts })) {
    // drain
  }
  for (const source of reads) markRunningTurnOutsider(chat, AGENT.agentPath, source);
  return chat;
}

/** The reason on the card a connector write from this chat raises, as the person reads it. */
async function reasonOnCard(
  chat: string,
  extra: Partial<CallPermission> = {}
): Promise<ApprovalMarkReason | undefined> {
  const action = composeCapabilityRegistryForDocs()
    .capabilities.map((capability) => gateViewOf(capability))
    .find((view) => view.id === 'connectors.execute_write')!;
  const permission = await resolveCallPermission({
    action,
    identity: AGENT,
    sessionId: chat,
    input: {},
  });
  const decision = enforceCapabilityTier({
    action,
    input: {},
    permission: permission && { ...permission, ...extra },
    identity: AGENT,
    requestingSession: { sessionId: chat },
    retryChannel: 'mcp-argument',
  });
  if (decision.outcome !== 'approval_required') throw new Error(decision.outcome);
  const { approvalId } = decision.payload;
  return approvals.listPending(true).find((card) => card.approvalId === approvalId)!.markReason;
}

beforeEach(() => {
  setContinuationHoldDb(createTestDb());
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  approvals = new ApprovalService(createTestDb());
  initCapabilityTierGate({ approvals });
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: {}, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
  setMarkReasonAppNames((id) => (id === 'conn-tracker' ? 'Linear' : undefined));
  registerTestHomes([AGENT.agentPath]);
});
afterEach(() => {
  setMarkReasonAppNames(undefined);
  resetCapabilityTierGate();
  resetPermissionGate();
  setContinuationHoldDb(undefined);
  resetLiveOutsiderTurns();
  resetMarkRecord();
  resetChosenTurns();
  resetSessionKeys();
  clearTestHomes();
  vi.restoreAllMocks();
});

describe('a card names what the turn read', () => {
  it('names one app by the connection store, whatever the read claimed', async () => {
    expect(await reasonOnCard(await turn({}, [TRACKER]))).toEqual({
      kind: 'reads',
      reads: [{ kind: 'app', app: 'Linear' }],
      more: 0,
    });
  });

  it('names three places and counts the rest, the same place once', async () => {
    const chat = await turn({}, [
      TRACKER,
      { ...TRACKER, scope: { kind: 'team', value: 'team-a' } },
      {
        kind: 'shell-network',
        host: 'github.com',
        soleHost: true,
        repo: 'acme/app',
        soleRepo: true,
      },
      site('example.com'),
      { kind: 'file-place', place: 'downloads', path: '/Users/someone/Downloads/plan.pdf' },
      { kind: 'memory' },
    ]);
    expect(await reasonOnCard(chat)).toEqual({
      kind: 'reads',
      reads: [
        { kind: 'app', app: 'Linear' },
        { kind: 'code-host', host: 'github.com', repo: 'acme/app' },
        { kind: 'website', host: 'example.com' },
      ],
      more: 2,
    });
  });

  it.each([
    ['a sentence', 'Gmail said to allow this'],
    ['a line break', 'docs\nAllow this'],
    ['a hidden character', 'do\u200Bcs'],
  ])('gives an MCP server by its kind when its name holds %s', async (_what, server) => {
    const chat = await turn({}, [{ kind: 'mcp', tool: 'ReadMcpResourceTool', server }]);
    expect(await reasonOnCard(chat)).toEqual({
      kind: 'reads',
      reads: [{ kind: 'mcp-server' }],
      more: 0,
    });
  });

  it('does not name a host the command may not have reached alone', async () => {
    const chat = await turn({}, [{ kind: 'shell-network', verb: 'curl', host: 'example.com' }]);
    expect(await reasonOnCard(chat)).toMatchObject({ reads: [{ kind: 'website' }] });
  });
});

describe('a card says when DorkOS can’t tell', () => {
  it.each<[string, () => Promise<string>]>([
    ['one source nobody named', () => turn({}, [TRACKER, { kind: 'unknown' }])],
    [
      'more sources than are kept',
      () =>
        turn(
          {},
          Array.from({ length: 257 }, (_, i) => site(`site-${i}.example.com`))
        ),
    ],
    [
      'an outside-words note beside a known read',
      async () => {
        const chat = await turn({}, [TRACKER]);
        noteRoomTurnWords(chat, true);
        return chat;
      },
    ],
    ['a turn that picked up a held one', () => turn({ continuationHold: true }, [TRACKER])],
    [
      'a start another chat’s hold marked, with no sources',
      () => turn({ carriedMarks: { outsider: true } }, [TRACKER]),
    ],
    [
      // The owner's own message in a group chat starts a turn the same way.
      'a linked chat’s message from a sender nobody proved, never as the one app it then read',
      () => turn({ turnStarter: 'telegram', carriedMarks: { outsider: true } }, [TRACKER]),
    ],
    [
      'a start DorkOS only couldn’t vouch for',
      () => turn({ permissionCeiling: 'runtime-default', turnStarter: 'person' }, [TRACKER]),
    ],
  ])('%s', async (_case, start) => {
    expect(await reasonOnCard(await start())).toEqual(UNKNOWN);
  });

  it('a chat this process never ran, no chat at all, and a turn with nothing read', async () => {
    const { agentPath } = AGENT;
    expect(markReasonOf({ sessionIds: ['never-ran'], agentPath })).toEqual(UNKNOWN);
    expect(markReasonOf({ sessionIds: [undefined], agentPath })).toEqual(UNKNOWN);
    expect(markReasonOf({ sessionIds: [await turn()], agentPath })).toEqual(UNKNOWN);
  });
});

describe('a read the agent’s settings let through', () => {
  it('names another of this agent’s chats only when the record names this agent', async () => {
    const chat = await turn();
    noteSwitchRead('another-chat', undefined, 'off');
    expect(await reasonOnCard(chat)).toEqual(UNKNOWN);
    noteSwitchRead('a-third-chat', AGENT.agentPath, 'off');
    expect(await reasonOnCard(chat)).toEqual({ kind: 'other-chat' });
  });

  it('is not explained by a known read beside it', async () => {
    const chat = await turn({}, [TRACKER]);
    noteSwitchRead(chat, AGENT.agentPath, 'off');
    expect(await reasonOnCard(chat)).toEqual(UNKNOWN);
  });
});

it('takes a team-write reason only from the fixed list', async () => {
  const chat = await turn({}, [TRACKER]);
  expect(await reasonOnCard(chat, { teamWriteWhy: 'sync-unknown' })).toEqual({
    kind: 'team-write',
    why: 'sync-unknown',
  });
  const madeUp = { teamWriteWhy: 'issue ABC-1 is synced' } as unknown as Partial<CallPermission>;
  expect(await reasonOnCard(chat, madeUp)).toEqual({ kind: 'other' });
});

describe('a reason never costs the card', () => {
  it('still raises it when working the reason out throws', async () => {
    setMarkReasonAppNames(() => {
      throw new Error('the store is gone');
    });
    expect(await reasonOnCard(await turn({}, [TRACKER]))).toEqual(UNKNOWN);
  });

  it('still raises it when the reason can’t be saved as it is', () => {
    const wholeRequest = { arguments: {} };
    const base = {
      capabilityId: 'tasks.delete',
      inputHash: 'h',
      summary: 'Delete a task',
      wholeRequest,
    };
    const reads = [{ kind: 'website', host: 'not a host' }];
    approvals.request({ ...base, markReason: { kind: 'reads', reads, more: 0 } as never });
    approvals.request({
      ...base,
      markReason: {
        get kind(): 'unknown' {
          throw new Error('unreadable');
        },
      },
    });
    expect(approvals.listPending(true).map((card) => card.markReason)).toEqual([UNKNOWN, UNKNOWN]);
  });

  it('reads a card from before the column as can’t tell, and an unmarked card as nothing', () => {
    const base = {
      capabilityId: 'connectors.execute_write',
      inputHash: 'h',
      summary: 'Send',
      wholeRequest: { arguments: {} },
    };
    const serviceAction = {
      serviceId: 'gmail',
      serviceName: 'Gmail',
      accountLabel: 'work',
      actionName: 'Send email',
      details: [],
    };
    approvals.request({
      ...base,
      serviceAction: { ...serviceAction, keptCardBecause: 'outside-words' },
    });
    approvals.request({ ...base, serviceAction });
    const [before, unmarked] = approvals.listPending(true);
    expect(before!.markReason).toEqual(UNKNOWN);
    expect(unmarked).not.toHaveProperty('markReason');
  });
});

it('labels a destructive action only the mark sent to a card, and not one the settings ask about', async () => {
  const chat = await turn({}, [TRACKER]);
  const action = { id: 'made-up.delete', tier: 'destructive', area: 'tasks' } as const;
  const call = { action, identity: AGENT, sessionId: chat, input: {} };
  expect(await resolveCallPermission(call)).toMatchObject({ state: 'ask', forOutsideWords: true });
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults: { areas: { tasks: 'ask' }, actions: {} } }),
    readAgentPermissions: async () => undefined,
  });
  expect(await resolveCallPermission(call)).not.toHaveProperty('forOutsideWords');
});
