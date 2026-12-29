/**
 * The one agent registry route still served by hand (DOR-4978): `POST /agents/:id/heartbeat`,
 * which a network sign-in may send on purpose, so it waits for Security to approve a network mode
 * for it. Every other `/api/mesh/*` path is a capability the mount serves
 * (`services/mesh/doors/mesh-capabilities.ts`).
 *
 * The heartbeat's `agent.status_changed` event is not the caller's doing: it
 * records DorkOS noticing a health transition, so it stays `system` /
 * `System`. See `routes/__tests__/route-activity-actor.test.ts`, which exempts
 * that one site by name.
 *
 * @module routes/mesh
 */
import { Hono } from 'hono';
import { HeartbeatRequestSchema } from '@dorkos/shared/mesh-schemas';
import type { ActivityService } from '../services/record/activity/activity-service.js';
import type { ApiEnv } from '../http/api-chain.js';
import { readJsonBody } from '@dorkos/http-kit';
import { agentNotFound } from './mesh-problems.js';
import type { TopologyEnrichmentDeps } from './mesh-topology.js';

/** Registry, activity and topology services the Mesh HTTP routes use. */
export interface MeshRouterDeps extends TopologyEnrichmentDeps {
  /** Where registrations and removals are recorded; absent in a test that does not watch it. */
  activity?: ActivityService;
}

/**
 * Create the hand-served Mesh route: an agent's heartbeat.
 *
 * @param deps - MeshCore, the activity feed, and the subsystems topology enrichment reads
 * @returns The routes, to mount at `/api/mesh`.
 */
export function createMeshRoutes(deps: MeshRouterDeps): Hono<ApiEnv> {
  const { meshCore, activity: activityService } = deps;
  const router = new Hono<ApiEnv>();

  // POST /agents/:id/heartbeat — Record a heartbeat for an agent
  router.post('/agents/:id/heartbeat', async (c) => {
    const id = c.req.param('id');
    const parsed = HeartbeatRequestSchema.safeParse(readJsonBody(c, { emptyAs: {} }));
    const event = parsed.success ? (parsed.data.event ?? 'heartbeat') : 'heartbeat';
    const healthBefore = meshCore.getAgentHealth(id);
    if (!healthBefore) return agentNotFound(c);

    const previousStatus = healthBefore.status;
    meshCore.updateLastSeen(id, event);

    // Emit activity event only when health status actually transitions
    const healthAfter = meshCore.getAgentHealth(id);
    if (healthAfter && healthAfter.status !== previousStatus) {
      if (activityService) {
        await activityService.emit({
          // The one emit on this router that must NOT read the caller. Nobody
          // asked for this line: the caller sent a heartbeat, and DorkOS is the
          // one that noticed the health transition and is reporting it. Naming
          // the heartbeat's sender would say an agent changed its own status,
          // which is not what happened.
          actorType: 'system',
          actorLabel: 'System',
          category: 'agent',
          eventType: 'agent.status_changed',
          resourceType: 'agent',
          resourceId: id,
          resourceLabel: healthAfter.name,
          summary: `${healthAfter.name} is now ${healthAfter.status}`,
          linkPath: '/agents',
        });
      }
    }

    return c.json({ success: true });
  });

  return router;
}
