/**
 * The chat reads on the capability mount, for a test that builds its own app
 * from the session routes: `GET /api/sessions/:id` is `sessions.get` there,
 * not a hand route (DOR-4978). Mount at `/`.
 */
import type { Hono } from 'hono';
import { noopLogger } from '@dorkos/shared/logger';
import type { ApiEnv } from '../../http/api-chain.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { chatReadCapabilities } from '../../services/core/runtime-doors/chat-read-capabilities.js';
import { chatWindowDomain } from '../../services/core/runtime-doors/chat-window-capabilities.js';

/** The chat read capabilities' routes, answering through the session routes' read control. */
export function chatReadRoutes(): Hono<ApiEnv> {
  const registry = composeRegistry([chatWindowDomain], { logger: noopLogger });
  return createCapabilityHttpRoutes({
    registry: () => registry,
    capabilities: chatReadCapabilities,
  });
}

/**
 * Mount the session routes at `/api/sessions` and the chat reads beside them.
 *
 * @param app - The app to mount on.
 * @param sessions - The session routes.
 */
export function mountSessionRoutes(app: Hono<ApiEnv>, sessions: Hono<ApiEnv>): void {
  app.route('/api/sessions', sessions).route('/', chatReadRoutes());
}
