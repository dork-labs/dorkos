/**
 * The allowance harness's agent-shell part (DOR-5645): the chat-turn reads and the principal port
 * the doors read, and the calls a test makes through a door or the MCP tool, over the harness's
 * own registry. Split out of `allowance-harness.ts`, which stays under the line limit.
 */
import type { ApprovalService } from '../../../core/approvals/index.js';
import type { CapabilityRegistry } from '../../../core/capabilities/index.js';
import type { ServerPrincipalProof } from '../../../core/connections-lease/index.js';

/** What a test reaches through the agent-shell part. */
export interface AgentShellHarness {
  /** One call through an agent-shell door from the chat: ran, or the refusal's code or card. */
  shell(
    id: string,
    chat: string,
    input: Record<string, unknown>,
    opts?: { door?: boolean; approvalToken?: string; noHold?: boolean }
  ): Promise<{ outcome: string; cards: number; approvalId?: string; approvalToken?: string }>;
  /** A person says yes to one card. */
  grantCard(approvalId: string): void;
  /** One read from the chat through its MCP tool. */
  read(chat: string, operationRevisionId: string, args: Record<string, unknown>): Promise<string>;
  /** Whether the chat runs a turn, for the agent-shell bar's reads. */
  setShellLive(chat: string, live: boolean): void;
  /** Replace the chat's principal the shell port answers with; `undefined` for the real one. */
  setShellPrincipal(next: ((chat: string) => ServerPrincipalProof | undefined) | undefined): void;
}

/**
 * The agent-shell part of one harness.
 *
 * @param current - The harness's registry and approvals, read at call time.
 * @param principalFor - The chat's own runtime principal, as its MCP tools carry it.
 * @param agent - The harness's agent identity.
 * @param tracker - The connection a read goes to.
 */
export function agentShellPart(
  current: () => { registry: CapabilityRegistry; approvals: ApprovalService },
  principalFor: (chat: string) => ServerPrincipalProof,
  agent: { agentPath: string; displayName: string; createdAt: string },
  tracker: string
) {
  const live = new Set<string>();
  let principal: ((chat: string) => ServerPrincipalProof | undefined) | undefined;

  const deps = {
    chatTurnDeps: {
      agentIdForPath: (agentPath: string) =>
        agentPath === agent.agentPath ? 'agent-wren' : undefined,
      resolveChat: (chat: string) => chat,
      liveRun: (chat: string) => (live.has(chat) ? { agentId: 'agent-wren' } : undefined),
      projectorBusy: () => false,
      chatAgentPath: async () => agent.agentPath,
    },
    agentShellPrincipals: {
      forChat: async (chat: string) => (principal ?? principalFor)(chat),
    },
  };

  const api: AgentShellHarness = {
    async shell(id, chat, input, opts = {}) {
      const { registry, approvals } = current();
      type Refusal = {
        payload?: { code?: string };
        decision?: { outcome?: string; payload?: { approvalId?: string; approvalToken?: string } };
      };
      let card: { approvalId?: string; approvalToken?: string } = {};
      const outcome = await registry
        .invoke(id, input, {
          identity: opts.noHold ? agent : { ...agent, chatId: chat },
          request: { agentShellDoor: opts.door ?? true } as never,
          ...(opts.approvalToken ? { approvalToken: opts.approvalToken } : {}),
          retryChannel: 'http-header',
        })
        .then(
          () => 'ran',
          (error: Refusal) => {
            const { approvalId, approvalToken } = error.decision?.payload ?? {};
            if (approvalId && approvalToken) card = { approvalId, approvalToken };
            return error.payload?.code ?? error.decision?.outcome ?? String(error);
          }
        );
      return { outcome, cards: approvals.listPending().length, ...card };
    },
    grantCard(approvalId) {
      current().approvals.grant(approvalId);
    },
    read(chat, operationRevisionId, args) {
      return current()
        .registry.invoke(
          'connectors.execute_read',
          { connectionId: tracker, operationRevisionId, arguments: args },
          { serverPrincipal: principalFor(chat), identity: agent }
        )
        .then(() => 'ran');
    },
    setShellLive(chat, on) {
      if (on) live.add(chat);
      else live.delete(chat);
    },
    setShellPrincipal(next) {
      principal = next;
    },
  };

  return {
    deps,
    api,
    reset() {
      live.clear();
      principal = undefined;
    },
  };
}
