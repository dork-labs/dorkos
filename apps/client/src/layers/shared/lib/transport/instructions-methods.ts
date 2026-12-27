/**
 * Agent instructions Transport method factory (spec `context-viewer` phase 3):
 * what every agent is told, and what one agent will be told. Read only.
 *
 * @module shared/lib/transport/instructions-methods
 */
import type {
  InstructionsQuery,
  InstructionsView,
} from '@dorkos/shared/agent-instructions-schemas';
import { createTransportApiClient } from './api-client';

/**
 * Create the agent instructions methods bound to a base URL.
 *
 * @param baseUrl - Server base URL (already includes `/api`).
 */
export function createInstructionsMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    async getAgentInstructionsTemplate(
      query: Partial<InstructionsQuery>
    ): Promise<InstructionsView> {
      // What was not chosen stays out of the query, as it always has.
      return (await api.call('instructions.view_template', {
        query: { runtime: query.runtime, place: query.place, level: query.level },
      })) as InstructionsView;
    },

    async getAgentInstructionsPreview(
      agentId: string,
      query: Partial<InstructionsQuery>
    ): Promise<InstructionsView> {
      return (await api.call('instructions.view_agent', {
        path: { agentId },
        query: { runtime: query.runtime, place: query.place, level: query.level },
      })) as InstructionsView;
    },
  };
}
