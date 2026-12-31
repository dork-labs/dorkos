/**
 * An Allowed saved on one exact action that asks by default: it runs in a turn DorkOS recorded for
 * a named agent, and asks in every other turn. Each turn here is a real recorded one.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '@dorkos/test-utils/db';
import type { AgentRuntime, MessageOpts } from '@dorkos/shared/agent-runtime';
import type { PermissionConfigInput } from '@dorkos/shared/permissions';
import type { StreamEvent } from '@dorkos/shared/types';
import { CLAUDE_CODE_CAPABILITIES } from '../../../runtimes/claude-code/runtime-constants.js';
import { noteOwnersCleanSend } from '../../turn-power/held-chat-mark.js';
import { recordTurnLevels } from '../../turn-power/turn-levels.js';
import {
  endReadMark,
  noteReadMark,
  resetLiveOutsiderTurns,
} from '../../turn-power/live-outsider-turns.js';
import { markRunningTurnOutsider, turnReadOutsideWords } from '../../turn-power/outsider-turn.js';
import { markReasonOf } from '../../turn-power/mark-record/card-reason.js';
import { setOutsideTextPort } from '../../turn-power/mark-record/outside-text-switch.js';
import { setTrustedSourcesPort } from '../../turn-power/mark-record/trusted-sources.js';
import { resetChosenTurns } from '../../turn-power/full-autonomy.js';
import { composeCapabilityRegistryForDocs } from '../../self-description/dorkos-registry.js';
import { ApprovalService } from '../../approvals/index.js';
import { eventFanOut } from '../../event-fan-out.js';
import type { AgentIdentity } from '../../agent-identity/agent-identity-service.js';
import { liftsSavedAllow } from '../approval-card/permission-lift.js';
import {
  enforceCapabilityTier,
  initCapabilityTierGate,
  resetCapabilityTierGate,
  type GatedAction,
} from '../tier-enforcement.js';
import {
  initPermissionGate,
  resetPermissionGate,
  resolveCallPermission,
  type PermissionGatedAction,
} from '../permission-enforcement.js';

const AGENT: AgentIdentity = {
  agentPath: '/agents/made-up',
  displayName: 'Made-up',
  createdAt: '2026-01-01T00:00:00.000Z',
};
const EXECUTION = 'operator.update_agent_execution';
const LIFTABLE = [
  EXECUTION,
  'operator.update_agent_boundaries',
  'marketplace.link',
  'work-queue.configure',
  'work-queue.read_agent',
];
const MARKED: MessageOpts = { permissionCeiling: 'runtime-default' };
const KEY_LIMITED: MessageOpts = {
  permissionCeiling: { asks: 'when-risky', reach: 'edit', byKey: true },
};

let counter = 0;

/** Run one turn in a chat set to `stored`, a new one unless named, and answer the chat's id. */
async function ranTurn(stored: string, opts?: MessageOpts, chat?: string): Promise<string> {
  const sessionId = chat ?? `permission-lift-${(counter += 1)}`;
  const runtime = recordTurnLevels(
    {
      type: 'claude-code',
      getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
      async *sendMessage(): AsyncGenerator<StreamEvent> {
        yield { type: 'done', data: {} } as StreamEvent;
      },
    } as unknown as AgentRuntime,
    () => stored
  );
  for await (const _event of runtime.sendMessage(sessionId, 'hi', opts)) {
    // drain
  }
  return sessionId;
}

/** Save these defaults for everyone, on the Trusted preset. */
function save(defaults: PermissionConfigInput['defaults']): void {
  initPermissionGate({
    readConfig: () => ({ preset: 'trusted', defaults }),
    readAgentPermissions: async () => undefined,
  });
}

/** What the gate decides for one call. */
async function outcome(
  id: string,
  sessionId: string | undefined,
  identity: AgentIdentity | null = AGENT,
  input: Record<string, unknown> = {}
) {
  const found = composeCapabilityRegistryForDocs().capabilities.find((c) => c.id === id);
  if (!found) throw new Error(`${id} is not registered`);
  const action = found as unknown as GatedAction & PermissionGatedAction;
  const permission = await resolveCallPermission({
    action,
    input,
    ...(identity ? { identity } : {}),
    ...(sessionId ? { sessionId } : {}),
  });
  const decision = await enforceCapabilityTier({
    action,
    input,
    permission,
    ...(identity ? { identity } : {}),
    retryChannel: 'mcp-argument',
  });
  return decision.outcome;
}

beforeEach(() => {
  resetLiveOutsiderTurns();
  vi.spyOn(eventFanOut, 'broadcast').mockImplementation(() => {});
  initCapabilityTierGate({ approvals: new ApprovalService(createTestDb()) });
  save({ areas: {}, actions: Object.fromEntries(LIFTABLE.map((id) => [id, 'allowed'])) });
});
afterEach(() => {
  resetCapabilityTierGate();
  resetPermissionGate();
  setOutsideTextPort(undefined);
  setTrustedSourcesPort(undefined);
  resetLiveOutsiderTurns();
  resetChosenTurns();
  vi.restoreAllMocks();
});

describe('an Allowed saved on an action that asks by default', () => {
  it.each(LIFTABLE)('runs %s in our own turn', async (id) => {
    expect(await outcome(id, await ranTurn('acceptEdits'))).toBe('allowed');
  });

  it.each(LIFTABLE)('never runs %s in a turn that read outside words', async (id) => {
    expect(await outcome(id, await ranTurn('acceptEdits', MARKED))).not.toBe('allowed');
    // A chat set to Full asks nobody else anything, and still does not run these.
    expect(await outcome(id, await ranTurn('bypassPermissions', MARKED))).not.toBe('allowed');
  });

  it.each(LIFTABLE)(
    'never runs %s in a clean turn of a chat that read outside words',
    async (id) => {
      for (const level of ['acceptEdits', 'bypassPermissions']) {
        const chat = await ranTurn(level);
        expect(await outcome(id, chat)).toBe('allowed');
        noteReadMark(chat, AGENT.agentPath);
        // The next real turn ends the mark; the words are still in the chat.
        endReadMark(chat);
        await ranTurn(level, undefined, chat);
        expect(turnReadOutsideWords(chat, AGENT.agentPath)).toBe(false);
        expect(await outcome(id, chat)).not.toBe('allowed');
      }
    }
  );

  it.each(LIFTABLE)(
    'asks for %s in a chat that read outside text while Outside text is Don’t ask',
    async (id) => {
      setOutsideTextPort({ stopAt: () => 'off' });
      setTrustedSourcesPort({
        appOf: () => undefined,
        unaskedWritesIn: () => false,
        list: () => [],
        ownerMadeAt: () => true,
        outsideTextOff: () => true,
      });
      for (const level of ['acceptEdits', 'bypassPermissions']) {
        const chat = await ranTurn(level);
        markRunningTurnOutsider(chat, AGENT.agentPath, {
          kind: 'web',
          tool: 'WebFetch',
          host: 'example.com',
        });
        expect(await outcome(id, chat)).not.toBe('allowed');
        // The owner's own next message starts a clean turn; the words are still in the chat.
        const messageId = `owner-${chat}`;
        noteOwnersCleanSend(messageId, chat);
        await ranTurn(level, { messageId }, chat);
        expect(await outcome(id, chat)).not.toBe('allowed');
      }
    }
  );

  it.each(LIFTABLE)('never runs %s in a clean turn after outside words started one', async (id) => {
    for (const level of ['acceptEdits', 'bypassPermissions']) {
      const chat = await ranTurn(level, MARKED);
      await ranTurn(level, undefined, chat);
      expect(turnReadOutsideWords(chat, AGENT.agentPath)).toBe(false);
      expect(await outcome(id, chat)).not.toBe('allowed');
    }
  });

  it.each(LIFTABLE)(
    'counts for %s in a turn under an API key’s limit only once a person’s turn follows',
    async (id) => {
      for (const level of ['acceptEdits', 'bypassPermissions']) {
        const chat = await ranTurn(level, KEY_LIMITED);
        expect(await outcome(id, chat)).not.toBe('allowed');
        await ranTurn(level, undefined, chat);
        expect(await outcome(id, chat)).toBe('allowed');
      }
    }
  );

  it('says on the card what an earlier turn of the chat read', async () => {
    const chat = await ranTurn('acceptEdits');
    noteReadMark(chat, AGENT.agentPath, { kind: 'chat' } as never);
    endReadMark(chat);
    await ranTurn('acceptEdits', undefined, chat);
    const found = composeCapabilityRegistryForDocs().capabilities.find((c) => c.id === EXECUTION);
    const permission = await resolveCallPermission({
      action: found as unknown as PermissionGatedAction,
      input: {},
      identity: AGENT,
      sessionId: chat,
    });
    expect(permission).toMatchObject({ state: 'ask', forOutsideWords: true });
    // It offers nothing: the running turn has no mark to lift.
    expect(permission).not.toHaveProperty('markAlone');
    expect(markReasonOf({ sessionIds: [chat], agentPath: AGENT.agentPath })).toMatchObject({
      kind: 'reads',
      reads: [{ kind: 'chat' }],
    });
  });

  it('asks when no agent is named, or the turn was never recorded', async () => {
    const chat = await ranTurn('acceptEdits');
    expect(await outcome(EXECUTION, chat, null)).toBe('approval_required');
    expect(await outcome(EXECUTION, undefined)).toBe('approval_required');
    expect(await outcome(EXECUTION, 'a-chat-with-no-turn')).toBe('approval_required');
  });

  it('never counts for a mini app’s delete, or where no chat has the tool', async () => {
    const chat = await ranTurn('acceptEdits');
    const tool = { id: 'ext_notes.wipe', area: 'extensions', tier: 'destructive' } as const;
    expect(liftsSavedAllow(tool, AGENT, chat)).toBe(true);
    const source = { kind: 'extension', id: 'notes', name: 'Notes' } as const;
    expect(liftsSavedAllow({ ...tool, source }, AGENT, chat)).toBe(false);
    // Nor for an action no chat can call as a tool.
    expect(liftsSavedAllow({ ...tool, surfaces: {} }, AGENT, chat)).toBe(false);
  });

  it('still asks about a change of account, which decides what is billed', async () => {
    const chat = await ranTurn('acceptEdits');
    expect(await outcome(EXECUTION, chat, AGENT, { model: 'm' })).toBe('allowed');
    expect(await outcome(EXECUTION, chat, AGENT, { account: 'spare' })).toBe('approval_required');
    expect(await outcome(EXECUTION, chat, AGENT, { account: null })).toBe('approval_required');
  });

  it('refuses an agent whose access was turned off', async () => {
    const off: AgentIdentity = { ...AGENT, inactive: 'revoked' };
    expect(await outcome(EXECUTION, await ranTurn('acceptEdits'), off)).toBe('denied');
  });

  it('still asks when only the area is Allowed', async () => {
    save({ areas: { agents: 'allowed', packages: 'allowed' }, actions: {} });
    const chat = await ranTurn('acceptEdits');
    expect(await outcome(EXECUTION, chat)).toBe('approval_required');
    expect(await outcome('marketplace.link', chat)).toBe('approval_required');
  });
});
