/**
 * The chat doors on the capability mount, for a test that builds its own app from
 * the session routes: a chat's reads, its settings and open, fork, plugin reload and
 * Switch now are capabilities there, not hand routes (DOR-4978). Mount at `/`.
 */
import type { Hono } from 'hono';
import { noopLogger } from '@dorkos/shared/logger';
import type { ApiEnv } from '../../http/api-chain.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { chatWindowDomain } from '../../services/core/runtime-doors/chat-window-capabilities.js';

/** The chat window domain's routes, answering through the controls the session routes wire. */
export function chatReadRoutes(): Hono<ApiEnv> {
  const registry = composeRegistry([chatWindowDomain], { logger: noopLogger });
  return createCapabilityHttpRoutes({
    registry: () => registry,
    capabilities: chatWindowDomain.capabilities,
  });
}

/**
 * Mount the session routes at `/api/sessions` and the chat doors beside them.
 *
 * @param app - The app to mount on.
 * @param sessions - The session routes.
 */
export function mountSessionRoutes(app: Hono<ApiEnv>, sessions: Hono<ApiEnv>): void {
  app.route('/api/sessions', sessions).route('/', chatReadRoutes());
}
