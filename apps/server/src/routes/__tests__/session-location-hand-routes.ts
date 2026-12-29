/**
 * The routes that read a folder back and started a chat as they were before they became
 * capabilities (DOR-4978), word for word, for `session-location-doors.test.ts` to ask beside the two doors that replaced them.
 */
import { randomUUID } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { AgentManifestSchema } from '@dorkos/shared/mesh-schemas';
import type { MeshCore } from '@dorkos/mesh';
import { BoundaryError, validateBoundaryOrDorkHome } from '../../lib/boundary.js';
import type { ApiEnv } from '../../http/api-chain.js';
import { problem, readJsonBody, sendProblem } from '@dorkos/http-kit';
import { boundaryProblem } from '../../http/problems/boundary-refusal.js';
import { honoRequestFacts } from '../../http/request-facts.js';
import type { SessionLocationStore } from '../../services/core/runtime-seam/session-location-store.js';
import { assessSessionLocationPerson, sessionLocationOwnerId } from '../session-person-birth.js';

const idSchema = z.uuid();
const allocateBody = z.strictObject({});
/** A saved folder this caller does not have. */
const locationMissing = (c: Context<ApiEnv>) =>
  problem(c, 'not_found', { detail: 'Chat folder not found.' });
/** A registered agent this caller cannot start a chat with. */
const agentMissing = (c: Context<ApiEnv>) =>
  problem(c, 'not_found', { detail: 'That agent isn’t registered here.' });
/** A new chat id that collided with one already in use: nothing was started. */
const chatConflict = (c: Context<ApiEnv>) =>
  problem(c, 'conflict', { detail: 'Couldn’t start a new chat. Try again.' });
const registeredAgentBody = z.strictObject({
  kind: z.literal('registered-agent'),
  agentId: AgentManifestSchema.shape.id,
});

interface SessionLocationRouteOptions {
  /** The same live Mesh used to resolve the agent on first send. */
  meshCore?: Pick<MeshCore, 'getProjectPath'>;
  /** Internal mint edge. Production uses randomUUID and never retries a collision. */
  mintChatId?: () => string;
}

/**
 * Build the saved-location read and chat allocation routes on the installation database.
 *
 * @param store - The saved folders and person allocations, bound to the installation database.
 * @param options - The current Mesh and optional deterministic fixture mint edge.
 * @returns The routes protected by the existing location person bar.
 */
export function handSessionLocationRoutes(
  store: SessionLocationStore,
  options: SessionLocationRouteOptions = {}
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  const mintChatId = options.mintChatId ?? randomUUID;
  // Every path under the mount, routed or not, as the Express `router.use` ran.
  router.use('*', async (c, next) => {
    const refusal = assessSessionLocationPerson(honoRequestFacts(c));
    if (refusal) return sendProblem(c, refusal.body);
    await next();
  });
  // POST / is `sessions.save_location` on the capability mount (DOR-4978), which asks the same
  // bar before anything else.
  router.get('/:id', async (c) => {
    const id = c.req.param('id');
    if (!idSchema.safeParse(id).success) return locationMissing(c);
    const ownerId = sessionLocationOwnerId(honoRequestFacts(c));
    const location = store.owned(id, ownerId);
    if (!location) return locationMissing(c);
    try {
      const cwd = await validateBoundaryOrDorkHome(location.cwd);
      return c.json({ cwd });
    } catch (error) {
      if (error instanceof BoundaryError) return boundaryProblem(c, error);
      throw error;
    }
  });
  router.post('/chats', (c) => {
    const parsed = registeredAgentBody.safeParse(readJsonBody(c));
    if (!parsed.success)
      return problem(c, 'invalid_request', { detail: 'Choose a registered agent.' });
    const ownerId = sessionLocationOwnerId(honoRequestFacts(c));
    const { agentId } = parsed.data;
    const projectPath = options.meshCore?.getProjectPath(agentId);
    if (!projectPath) return agentMissing(c);
    const result = store.allocateAgentChat(mintChatId, ownerId, agentId, projectPath);
    if (result.kind === 'missing') return agentMissing(c);
    if (result.kind === 'conflict') return chatConflict(c);
    return c.json({ sessionId: result.sessionId }, 201);
  });
  router.post('/:id/chats', async (c) => {
    const id = c.req.param('id');
    if (!idSchema.safeParse(id).success) return locationMissing(c);
    const raw = readJsonBody(c);
    if (!allocateBody.safeParse(raw === undefined ? {} : raw).success)
      return problem(c, 'invalid_request', { detail: 'Send an empty chat request.' });

    const ownerId = sessionLocationOwnerId(honoRequestFacts(c));
    const location = store.owned(id, ownerId);
    if (!location) return locationMissing(c);
    try {
      const cwd = await validateBoundaryOrDorkHome(location.cwd);
      if (cwd !== location.cwd) return locationMissing(c);
      const result = store.allocateLocationChat(mintChatId, ownerId, location);
      if (result.kind === 'missing') return locationMissing(c);
      if (result.kind === 'conflict') return chatConflict(c);
      return c.json({ sessionId: result.sessionId, launchRef: id }, 201);
    } catch (error) {
      if (error instanceof BoundaryError) return boundaryProblem(c, error);
      throw error;
    }
  });
  return router;
}
