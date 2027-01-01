/**
 * A connected-app row set to Ask, all the way through the registry: one card, nothing sent until a
 * person says yes, and that yes runs the call once. Real registry, tier gate, approvals, connector
 * authorization and broker; only the provider and the runtime are scripted.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { connectionOperationGrants, connectorOperationRevisions } from '@dorkos/db';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { PermissionState } from '@dorkos/shared/permissions';
import type { StreamEvent } from '@dorkos/shared/types';
import { ApprovalService } from '../../../../core/approvals/index.js';
import {
  CapabilityGateRefusal,
  initCapabilityTierGate,
  initPermissionGate,
} from '../../../../core/capabilities/index.js';
import { permissionGateSources } from '../../../../core/capabilities/permission-enforcement.js';
import {
  appRowTakesCall,
  setAppRowServerFacts,
} from '../../../../core/prompts/app-row-decision.js';
import { resetChosenTurns } from '../../../../core/turn-power/full-autonomy.js';
import { setTrustedSourcesPort } from '../../../../core/turn-power/mark-record/trusted-sources.js';
import { recordTurnLevels } from '../../../../core/turn-power/turn-levels.js';
import { CLAUDE_CODE_CAPABILITIES } from '../../../../runtimes/claude-code/runtime-constants.js';
import {
  AGENT,
  AGENT_ID,
  ISSUE_QUERY,
  LINEAR_A,
  REV,
  freshSession,
  grantRead,
  runtimePrincipal,
  useLinearQueryHarness,
} from '../../__tests__/linear-query/linear-query.fixtures.js';

const EXACT = { connectionId: LINEAR_A, operationRevisionId: REV.readIssue, arguments: {} };
const QUERY = {
  connectionId: LINEAR_A,
  linearQuery: { document: ISSUE_QUERY, variables: { id: 'DOR-1' } },
};

const COMMENT = { ...EXACT, operationRevisionId: 'rev-linear-add-comment' };

type Door = 'tool' | 'shell' | 'query' | 'write';

describe('a connected app with Read set to Ask', () => {
  const h = useLinearQueryHarness();
  let approvals: ApprovalService;
  /** What Read and Add and change are set to. */
  let read: PermissionState | undefined;
  const rows = (): Record<string, PermissionState> =>
    read ? { 'app_every.read': read, 'app_every.change': read } : {};

  beforeEach(() => {
    read = 'ask';
    grantRead(h.db, LINEAR_A);
    approvals = new ApprovalService(h.db, { describeCapability: () => undefined });
    initCapabilityTierGate({ approvals });
    initPermissionGate({
      readConfig: () => ({
        preset: 'trusted',
        defaults: {
          areas: {},
          actions: rows(),
        },
      }),
      readAgentPermissions: async () => undefined,
    });
    setAppRowServerFacts({ describeAgent: async () => AGENT, networkOpen: () => false });
  });

  afterEach(() => {
    setAppRowServerFacts(undefined);
    setTrustedSourcesPort(undefined);
    resetChosenTurns();
  });

  /** Run one recorded turn at `level` in a new chat, and answer the chat's id. */
  async function ranTurn(level: string): Promise<string> {
    const chat = freshSession();
    const runtime = recordTurnLevels(
      {
        type: 'claude-code',
        getCapabilities: () => CLAUDE_CODE_CAPABILITIES,
        async *sendMessage(): AsyncGenerator<StreamEvent> {
          yield { type: 'done', data: {} } as StreamEvent;
        },
      } as unknown as AgentRuntime,
      () => level as never
    );
    for await (const _event of runtime.sendMessage(chat, 'hi')) {
      // drain
    }
    return chat;
  }

  /** Let the agent make one ordinary change. */
  function grantComment(): void {
    const at = '2026-12-01T12:00:00.000Z';
    h.db
      .insert(connectorOperationRevisions)
      .values({
        id: COMMENT.operationRevisionId,
        providerInstanceId: h.providerId,
        toolkit: 'linear',
        operationSlug: 'LINEAR_CREATE_LINEAR_COMMENT',
        toolkitVersion: '2026-12-01',
        schemaHash: 'sha256:comment',
        providerRevisionRef: 'provider-comment',
        capabilityClassification: 'write',
        retryPolicy: 'never',
        inputSchemaJson: '{"type":"object"}',
        discoveredAt: at,
      })
      .run();
    h.db
      .insert(connectionOperationGrants)
      .values({
        id: 'grant-comment',
        subjectType: 'agent',
        subjectId: AGENT_ID,
        agentId: AGENT_ID,
        connectionId: LINEAR_A,
        operationRevisionId: COMMENT.operationRevisionId,
        createdBy: 'operator',
        createdAt: at,
      })
      .run();
  }

  /** One call through a door, with the token its card gave when there is one. */
  function readThrough(door: Door, chat: string, approvalToken?: string): Promise<unknown> {
    const token = approvalToken ? { approvalToken } : {};
    if (door === 'tool' || door === 'write') {
      const [id, input] =
        door === 'tool'
          ? ['connectors.execute_read', EXACT]
          : ['connectors.execute_write', COMMENT];
      return h.registry.invoke(id, input, {
        identity: AGENT,
        sessionId: chat,
        serverPrincipal: runtimePrincipal(chat),
        ...token,
      });
    }
    return h.registry.invoke('connectors.shell_execute_read', door === 'query' ? QUERY : EXACT, {
      identity: { ...AGENT, chatId: chat },
      request: { agentShellDoor: true } as never,
      retryChannel: 'http-header',
      ...token,
    });
  }

  /** The card a call raised; anything else fails the test. */
  async function cardOf(call: Promise<unknown>) {
    const error = await call.then(
      () => new Error('ran without a card'),
      (caught: unknown) => caught
    );
    if (
      !(error instanceof CapabilityGateRefusal) ||
      error.decision.outcome !== 'approval_required'
    ) {
      throw error;
    }
    return error.decision.payload as { approvalId: string; approvalToken: string };
  }

  describe.each(['tool', 'shell', 'query'] as const)('through the %s door', (door) => {
    it.each(['bypassPermissions', 'acceptEdits'])(
      'shows a card at %s, sends nothing, and one yes runs it once',
      async (level) => {
        const chat = await ranTurn(level);
        const { approvalId, approvalToken } = await cardOf(readThrough(door, chat));
        expect(h.commands).toHaveLength(0);

        approvals.grant(approvalId);
        await readThrough(door, chat, approvalToken);
        expect(h.commands).toHaveLength(1);

        await cardOf(readThrough(door, chat, approvalToken));
        expect(h.commands).toHaveLength(1);
      }
    );
  });

  describe.each(['tool', 'write'] as const)('answered after the row changed (%s)', (door) => {
    it.each([undefined, 'allowed'] as const)(
      'follows the answer when it is now %s',
      async (now) => {
        grantComment();
        // So a saved Allowed counts for this agent.
        setTrustedSourcesPort({
          appOf: () => undefined,
          unaskedWritesIn: () => false,
          list: () => [],
          ownerMadeAt: () => true,
          outsideTextOff: () => false,
        });
        const chat = await ranTurn('bypassPermissions');
        const no = await cardOf(readThrough(door, chat));
        const yes = await cardOf(readThrough(door, chat));
        read = now;
        approvals.deny(no.approvalId);
        await expect(readThrough(door, chat, no.approvalToken)).rejects.toThrow();
        expect(h.commands).toHaveLength(0);
        approvals.grant(yes.approvalId);
        await readThrough(door, chat, yes.approvalToken);
        expect(h.commands).toHaveLength(1);
      }
    );
  });

  it('runs with no card when nothing is saved', async () => {
    read = undefined;
    await readThrough('tool', await ranTurn('acceptEdits'));
    expect(h.commands).toHaveLength(1);
  });

  it('shows a card when the choice is cleared after the runtime left the call to DorkOS', async () => {
    const chat = await ranTurn('acceptEdits');
    const appRows = { connectionId: LINEAR_A, rows: ['read'], paid: false, digest: 'handed-on' };
    const call = { identity: AGENT, sessionId: chat, appRows } as const;
    expect(await appRowTakesCall(call as never, permissionGateSources())).toBe(true);
    read = undefined;
    await cardOf(readThrough('tool', chat));
    expect(h.commands).toHaveLength(0);
  });
});
