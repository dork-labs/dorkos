/**
 * Mesh discovery, observability, topology, and agent identity Transport methods factory.
 *
 * @module shared/lib/transport/mesh-methods
 */
import type {
  AgentManifest,
  AgentManifestUpdate,
  AgentPathEntry,
  CreateAgentRequestBody,
  DenialRecord,
  AgentPauseList,
  AgentPauseResult,
  AgentHealth,
  MeshStatus,
  TopologyView,
  UpdateAccessRuleRequest,
  CrossNamespaceRule,
} from '@dorkos/shared/mesh-schemas';
import type { OperationInput } from '@dorkos/api-client';
import { LIST_PAGE_LIMIT, readAllPages } from '../read-all-pages';
import { createTransportApiClient } from './api-client';
import { fetchAllPages, fetchJSON } from './http-client';

/** Create all Mesh + Agent Identity methods bound to a base URL. */
export function createMeshMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    // --- Mesh Agent Discovery ---

    // Stays hand-written: `mesh.getAgents` is the document's only match for
    // `GET /api/mesh/agents/paths`; it reads that as one agent, the route sends `{ agents }` (DOR-5473).
    listMeshAgentPaths(): Promise<{ agents: AgentPathEntry[] }> {
      return fetchJSON(baseUrl, '/mesh/agents/paths');
    },

    // The roster comes in pages, newest registered first (DOR-4982); the app reads it whole.
    async listMeshAgents(filters?: {
      runtime?: string;
      capability?: string;
    }): Promise<{ agents: AgentManifest[] }> {
      type Page = { agents: AgentManifest[]; nextCursor: string | null };
      const { rows } = await readAllPages(
        async (cursor) =>
          (await api.call('mesh.list_agents', {
            query: {
              runtime: filters?.runtime as AgentManifest['runtime'] | undefined,
              capability: filters?.capability,
              cursor,
              limit: LIST_PAGE_LIMIT,
            },
          })) as Page,
        (p) => p.agents,
        '/mesh/agents'
      );
      return { agents: rows };
    },

    async getMeshAgent(id: string): Promise<AgentManifest> {
      return (await api.call('mesh.getAgents', { path: { id } })) as AgentManifest;
    },

    async registerMeshAgent(
      path: string,
      overrides?: Partial<AgentManifest>,
      approver?: string,
      scanRoot?: string
    ): Promise<AgentManifest> {
      return (await api.call('mesh.register_agent', {
        // The cast is a known gap: the document makes `description` required in `overrides`,
        // which the route does not (it defaults it), so a partial manifest does not type (DOR-5473).
        body: {
          path,
          ...(overrides && { overrides }),
          ...(approver && { approver }),
          ...(scanRoot && { scanRoot }),
        } as OperationInput<'mesh.register_agent'>['body'],
      })) as AgentManifest;
    },

    async updateMeshAgent(id: string, updates: AgentManifestUpdate): Promise<AgentManifest> {
      return (await api.call('mesh.updateAgents', {
        path: { id },
        // Same gap as `registerMeshAgent`: the document makes `description` required in an update.
        body: updates as OperationInput<'mesh.updateAgents'>['body'],
      })) as AgentManifest;
    },

    async unregisterMeshAgent(
      id: string
    ): Promise<{ success: boolean; blockedFromDiscovery?: boolean }> {
      return (await api.call('mesh.remove_agent', { path: { id } })) as {
        success: boolean;
        blockedFromDiscovery?: boolean;
      };
    },

    async deleteAgentData(id: string): Promise<{ success: boolean; deletedPath: string }> {
      return (await api.call('mesh.delete_agent_data', { path: { id } })) as {
        success: boolean;
        deletedPath: string;
      };
    },

    async denyMeshAgent(
      path: string,
      reason?: string,
      denier?: string
    ): Promise<{ success: boolean }> {
      return (await api.call('mesh.deny_folder', {
        body: { path, ...(reason && { reason }), ...(denier && { denier }) },
      })) as { success: boolean };
    },

    // Both lists below come in pages; these read them whole, in the server's order.
    async listDeniedMeshAgents(): Promise<{ denied: DenialRecord[] }> {
      const { rows } = await readAllPages(
        async (cursor) =>
          (await api.call('mesh.list_denied', {
            query: { cursor, limit: LIST_PAGE_LIMIT },
          })) as { denied: DenialRecord[]; nextCursor: string | null },
        (page) => page.denied,
        '/mesh/denied'
      );
      return { denied: rows };
    },

    /**
     * The folder goes in the query string: Remote Access refuses an encoded `/`
     * or `\` in a URL path, and every folder path holds one (DOR-4212).
     */
    async clearMeshDenial(path: string): Promise<{ success: boolean }> {
      return (await api.call('mesh.clear_denial', { query: { path } })) as { success: boolean };
    },

    // --- Pausing an agent everywhere (spec `audit-trail` PR5) ---

    async listAgentPauses(): Promise<AgentPauseList> {
      const { rows } = await readAllPages(
        async (cursor) =>
          (await api.call('agent.list_paused', {
            query: { cursor, limit: LIST_PAGE_LIMIT },
          })) as AgentPauseList & { nextCursor: string | null },
        (page) => page.pauses,
        '/agents/pauses'
      );
      return { pauses: rows };
    },

    async pauseAgent(agentId: string, reason?: string): Promise<AgentPauseResult> {
      return (await api.call('agent.pause', {
        path: { agentId },
        body: reason ? { reason } : {},
      })) as AgentPauseResult;
    },

    async resumeAgent(agentId: string, reason?: string): Promise<AgentPauseResult> {
      return (await api.call('agent.resume', {
        path: { agentId },
        body: reason ? { reason } : {},
      })) as AgentPauseResult;
    },

    // --- Mesh Observability ---

    async getMeshStatus(): Promise<MeshStatus> {
      return (await api.call('mesh.status', {})) as MeshStatus;
    },

    // Stays hand-written: `GET /api/mesh/agents/{id}/health` has no operationId (DOR-5473).
    getMeshAgentHealth(id: string): Promise<AgentHealth> {
      return fetchJSON(baseUrl, `/mesh/agents/${encodeURIComponent(id)}/health`);
    },

    // Stays hand-written: `POST /api/mesh/agents/{id}/heartbeat` has no operationId (DOR-5473).
    sendMeshHeartbeat(id: string, event?: string): Promise<{ success: boolean }> {
      return fetchJSON(baseUrl, `/mesh/agents/${encodeURIComponent(id)}/heartbeat`, {
        method: 'POST',
        body: JSON.stringify({ ...(event && { event }) }),
      });
    },

    // --- Mesh Topology ---

    async getMeshTopology(namespace?: string): Promise<TopologyView> {
      // An empty namespace has always meant "none": no query goes out.
      return (await api.call('mesh.topology', {
        query: { namespace: namespace || undefined },
      })) as TopologyView;
    },

    async updateMeshAccessRule(body: UpdateAccessRuleRequest): Promise<CrossNamespaceRule> {
      return (await api.call('mesh.set_access_rule', { body })) as CrossNamespaceRule;
    },

    // Stays hand-written: `GET /api/mesh/agents/{id}/access` has no operationId (DOR-5473).
    getMeshAgentAccess(agentId: string): Promise<{ agents: AgentManifest[] }> {
      return fetchJSON(baseUrl, `/mesh/agents/${encodeURIComponent(agentId)}/access`);
    },

    // --- Agent Identity ---

    async getAgentByPath(path: string): Promise<AgentManifest | null> {
      const res = await fetch(`${baseUrl}/agents/current?path=${encodeURIComponent(path)}`, {
        credentials: 'include',
      });
      if (!res.ok) throw new Error(`Couldn’t load the agent: ${res.statusText}`);
      return res.json();
    },

    async resolveAgents(paths: string[]): Promise<Record<string, AgentManifest | null>> {
      const data = await fetchJSON<{ agents: Record<string, AgentManifest | null> }>(
        baseUrl,
        '/agents/resolve',
        {
          method: 'POST',
          body: JSON.stringify({ paths }),
        }
      );
      return data.agents;
    },

    updateAgentByPath(path: string, updates: AgentManifestUpdate): Promise<AgentManifest> {
      return fetchJSON<AgentManifest>(baseUrl, `/agents/current?path=${encodeURIComponent(path)}`, {
        method: 'PATCH',
        body: JSON.stringify(updates),
      });
    },

    // Stays hand-written: the API document gives the `201` answer no body; the route sends the
    // new agent and its `_path` (DOR-5473).
    createAgent(opts: CreateAgentRequestBody): Promise<AgentManifest & { _path: string }> {
      return fetchJSON<AgentManifest & { _path: string }>(baseUrl, '/agents', {
        method: 'POST',
        body: JSON.stringify(opts),
      });
    },
  };
}
