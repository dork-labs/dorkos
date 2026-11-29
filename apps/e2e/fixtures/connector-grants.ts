/**
 * Saving an agent's access to a connected app from a preview, as the app's
 * access editor does (`POST /api/connectors/reconciliation/revisions`).
 *
 * @module fixtures/connector-grants
 */
import type { APIRequestContext, APIResponse } from '@playwright/test';

/** One agent's exact grants, as a save names them. */
export interface AgentGrant {
  /** The agent the grants are for. */
  agentId: string;
  /** The operation revisions it may use. */
  operationRevisionIds: string[];
}

/**
 * Save the grants a preview was read for.
 *
 * @param request - The request context of the signed-in owner.
 * @param apiUrl - The server's base address.
 * @param body - The preview's id and the grants to save.
 * @returns The server's answer.
 */
export function saveConnectorGrants(
  request: APIRequestContext,
  apiUrl: string,
  body: { previewId: string; grants: AgentGrant[] }
): Promise<APIResponse> {
  return request.post(`${apiUrl}/api/connectors/reconciliation/revisions`, { data: body });
}
