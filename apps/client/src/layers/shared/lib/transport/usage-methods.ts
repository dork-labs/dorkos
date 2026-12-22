/**
 * Turn usage Transport method (HTTP adapter): the local usage history,
 * `GET /api/runs/turn-usage`, through the generated API client.
 *
 * @module shared/lib/transport/usage-methods
 */
import type { TurnUsageReadQuery, TurnUsageReport } from '@dorkos/shared/turn-port';
import { createTransportApiClient } from './api-client';

/** Create the turn usage method bound to a base URL. */
export function createUsageMethods(baseUrl: string) {
  const api = createTransportApiClient(baseUrl);
  return {
    /** What agent turns on this computer used, grouped, over a window. */
    async getTurnUsage(query: TurnUsageReadQuery): Promise<TurnUsageReport> {
      const answer = await api.call('runs.turn_usage', {
        query: {
          groupBy: query.groupBy,
          from: query.from,
          to: query.to,
          agentId: query.agentId,
          model: query.model,
          utcOffsetMinutes: query.utcOffsetMinutes,
          limit: query.limit,
          cursor: query.cursor,
        },
      });
      // The document also lists the capability mount's 202 approval answer,
      // which a person's own read never gets; the cast keeps the report type.
      return answer as TurnUsageReport;
    },

    /** Delete the whole usage history on this computer. */
    async clearTurnUsage(): Promise<{ removed: number }> {
      // A person's own clear never gets the mount's 202, as with the read above.
      return (await api.call('runs.clear_turn_usage', {})) as { removed: number };
    },
  };
}
