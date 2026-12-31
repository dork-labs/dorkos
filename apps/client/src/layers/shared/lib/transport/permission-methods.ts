/**
 * Permissions Transport method factory (spec `agent-permissions` D10).
 *
 * The app's side of the permission routes: read the default layer, one agent,
 * and the history, and write the preset, the defaults and one agent. Every write
 * is refused by the server for anything that is not a person. Every call goes
 * through the generated API client (DOR-5473).
 *
 * @module shared/lib/transport/permission-methods
 */
import type {
  AddTrustedSourceBody,
  McpTrustCandidateListResponse,
  TrustedSourceListResponse,
  TrustedSourcesChangeResponse,
  AgentLevelResponse,
  AnswerOwnerMadeMovedBody,
  AgentOutsideTextChangeResponse,
  AgentOutsideTextResponse,
  AnswerOwnerMadePromptBody,
  OwnerMadeListResponse,
  OwnerMadeMovedResponse,
  OwnerMadeWriteResponse,
  SetOwnerMadeBody,
  AgentPermissionsResponse,
  OutsideTextChangeResponse,
  OutsideTextResponse,
  SetAgentOutsideTextBody,
  SetOutsideTextBody,
  PatchAgentPermissionsBody,
  PatchPermissionDefaultsBody,
  PermissionHistoryResponse,
  PermissionsResponse,
  SetPermissionPresetBody,
  UndoPermissionChangeBody,
  UndoPermissionChangeResponse,
} from '@dorkos/shared/permissions';
import type { PermissionWriteResult } from '@dorkos/shared/transport';
import { createTransportApiClient } from './api-client';

/**
 * Create the permission methods bound to a base URL.
 *
 * @param baseUrl - Server base URL (already includes `/api`).
 */
export function createPermissionMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    async getPermissions(): Promise<PermissionsResponse> {
      return (await api.call('permissions.get', {})) as PermissionsResponse;
    },

    // The document also lists each read capability's 202 approval answer, which
    // a person's own read never gets; the casts keep today's types.
    async getAgentPermissions(agentId: string): Promise<AgentPermissionsResponse> {
      return (await api.call('permissions.view_agent', {
        path: { agentId },
      })) as AgentPermissionsResponse;
    },

    async getAgentLevel(agentId: string): Promise<AgentLevelResponse> {
      return (await api.call('permissions.view_agent_level', {
        path: { agentId },
      })) as AgentLevelResponse;
    },

    async getOutsideText(): Promise<OutsideTextResponse> {
      return (await api.call('permissions.view_outside_text', {})) as OutsideTextResponse;
    },

    async getAgentOutsideText(agentId: string): Promise<AgentOutsideTextResponse> {
      return (await api.call('permissions.view_agent_outside_text', {
        path: { agentId },
      })) as AgentOutsideTextResponse;
    },

    async setOutsideText(body: SetOutsideTextBody): Promise<OutsideTextChangeResponse> {
      return (await api.call('permissions.set_outside_text', {
        body,
      })) as OutsideTextChangeResponse;
    },

    async setAgentOutsideText(
      agentId: string,
      body: SetAgentOutsideTextBody
    ): Promise<AgentOutsideTextChangeResponse> {
      return (await api.call('permissions.set_agent_outside_text', {
        path: { agentId },
        body,
      })) as AgentOutsideTextChangeResponse;
    },

    // Every page, joined: the Settings list shows every trusted source.
    async listTrustedSources(): Promise<TrustedSourceListResponse> {
      const trustedSources: TrustedSourceListResponse['trustedSources'] = [];
      const trustEnded: string[] = [];
      let cursor: string | undefined;
      for (;;) {
        const page = (await api.call('permissions.view_trusted_sources', {
          query: { limit: 200, ...(cursor ? { cursor } : {}) },
        })) as TrustedSourceListResponse;
        trustedSources.push(...(Array.isArray(page.trustedSources) ? page.trustedSources : []));
        trustEnded.push(...(Array.isArray(page.trustEnded) ? page.trustEnded : []));
        if (typeof page.nextCursor !== 'string') {
          return { trustedSources, trustEnded, nextCursor: null };
        }
        cursor = page.nextCursor;
      }
    },

    // Every page, joined: the add card picks from every MCP server that can be trusted.
    async listMcpTrustCandidates(): Promise<McpTrustCandidateListResponse> {
      const candidates: McpTrustCandidateListResponse['candidates'] = [];
      let cursor: string | undefined;
      for (;;) {
        const page = (await api.call('permissions.view_mcp_trust_candidates', {
          query: { limit: 200, ...(cursor ? { cursor } : {}) },
        })) as McpTrustCandidateListResponse;
        candidates.push(...(Array.isArray(page.candidates) ? page.candidates : []));
        if (typeof page.nextCursor !== 'string') return { candidates, nextCursor: null };
        cursor = page.nextCursor;
      }
    },

    // Trusting a source is a raise: the hold's 428 is waited through by the window's `fetch`.
    async addTrustedSource(body: AddTrustedSourceBody): Promise<TrustedSourcesChangeResponse> {
      return (await api.call('permissions.add_trusted_source', {
        body,
      })) as TrustedSourcesChangeResponse;
    },

    async removeTrustedSource(entryId: string): Promise<TrustedSourcesChangeResponse> {
      return (await api.call('permissions.remove_trusted_source', {
        path: { entryId },
      })) as TrustedSourcesChangeResponse;
    },

    async setPermissionPreset(
      body: SetPermissionPresetBody
    ): Promise<PermissionWriteResult<PermissionsResponse>> {
      return (await api.call('permissions.set_preset', {
        body,
      })) as PermissionWriteResult<PermissionsResponse>;
    },

    async patchPermissionDefaults(
      body: PatchPermissionDefaultsBody
    ): Promise<PermissionWriteResult<PermissionsResponse>> {
      return (await api.call('permissions.set_defaults', {
        body,
      })) as PermissionWriteResult<PermissionsResponse>;
    },

    async patchAgentPermissions(
      agentId: string,
      body: PatchAgentPermissionsBody
    ): Promise<PermissionWriteResult<AgentPermissionsResponse>> {
      // The document types each change as a loose record; the server sends
      // `PermissionChange`s, so the cast keeps today's type.
      return (await api.call('agents.updatePermissions', {
        path: { agentId },
        body,
      })) as PermissionWriteResult<AgentPermissionsResponse>;
    },

    // An empty agent, cursor or limit sends nothing, as the hand-written call did.
    async getPermissionHistory(
      query: { agentId?: string; cursor?: string; limit?: number } = {}
    ): Promise<PermissionHistoryResponse> {
      return (await api.call('permissions.view_history', {
        query: {
          agentId: query.agentId || undefined,
          cursor: query.cursor || undefined,
          limit: query.limit || undefined,
        },
      })) as PermissionHistoryResponse;
    },

    async undoPermissionChange(
      eventId: string,
      body: UndoPermissionChangeBody = {}
    ): Promise<UndoPermissionChangeResponse> {
      return (await api.call('permissions.undo_change', {
        path: { eventId },
        body,
      })) as UndoPermissionChangeResponse;
    },

    // Every page, joined: the list, its order and the one-time question want every agent.
    async listOwnerMade(): Promise<OwnerMadeListResponse> {
      const agents: OwnerMadeListResponse['agents'] = [];
      let cursor: string | undefined;
      for (;;) {
        const page = (await api.call('permissions.list_owner_made', {
          query: { limit: 200, ...(cursor ? { cursor } : {}) },
        })) as OwnerMadeListResponse;
        agents.push(...page.agents);
        if (page.nextCursor === null) return { ...page, agents };
        cursor = page.nextCursor;
      }
    },

    // Marking is a raise: the hold's 428 is waited through by the window's `fetch`.
    async setOwnerMade(agentId: string, body: SetOwnerMadeBody): Promise<OwnerMadeWriteResponse> {
      return (await api.call('agents.set_owner_made', {
        path: { agentId },
        body,
      })) as OwnerMadeWriteResponse;
    },

    async answerOwnerMadePrompt(body: AnswerOwnerMadePromptBody): Promise<OwnerMadeWriteResponse> {
      return (await api.call('permissions.answer_owner_made', {
        body,
      })) as OwnerMadeWriteResponse;
    },

    async answerOwnerMadeMoved(body: AnswerOwnerMadeMovedBody): Promise<OwnerMadeMovedResponse> {
      return (await api.call('permissions.answer_owner_made_moved', {
        body,
      })) as OwnerMadeMovedResponse;
    },
  };
}
