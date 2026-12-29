/**
 * The chat doors on the capability mount, for a test that builds its own app from
 * the session routes: a chat's reads, its settings and open, fork, plugin reload,
 * Switch now and the turn controls are capabilities there, not hand routes
 * (DOR-4978). Mount at `/`.
 */
import type { Hono } from 'hono';
import { noopLogger } from '@dorkos/shared/logger';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { ApiEnv } from '../../http/api-chain.js';
import type { MountedGroup } from '../../http/__tests__/hono-group-listener.js';
import { createCapabilitiesInvokeRoutes } from '../capabilities-invoke.js';
import { createCapabilityHttpRoutes } from '../capability-http.js';
import { answerAskControl } from '../session-answers.js';
import { composeRegistry } from '../../services/core/capabilities/index.js';
import { setAnswerAskControl } from '../../services/core/runtime-doors/chat-turns/answer-ask-capability.js';
import { chatWindowDomain } from '../../services/core/runtime-doors/chat-window-capabilities.js';
import { turnControlDomain } from '../../services/core/runtime-doors/turn-control-capabilities.js';

/** The chat window's and the turn controls' routes, answering through what the session routes wire. */
export function chatReadRoutes(): Hono<ApiEnv> {
  const registry = composeRegistry([chatWindowDomain, turnControlDomain], { logger: noopLogger });
  const routes = createCapabilityHttpRoutes({
    registry: () => registry,
    capabilities: [...chatWindowDomain.capabilities, ...turnControlDomain.capabilities],
  });
  routes.route('/api/capabilities', createCapabilitiesInvokeRoutes(registry));
  return routes;
}

/** The chat doors as one group, for `honoGroupListener`; list it after the session routes. */
export function chatDoorGroup(): MountedGroup {
  return { path: '/', routes: chatReadRoutes() };
}

/**
 * The chat doors with `POST /api/sessions/:id/answers` over a test's own runtime, for a test that
 * builds no session routes.
 *
 * @param runtime - The runtime every chat runs on; the registry's own when left out.
 */
export function answerDoorGroup(runtime?: () => AgentRuntime): MountedGroup {
  setAnswerAskControl(
    answerAskControl(() => true, runtime && { resolveRuntime: async () => runtime() })
  );
  return chatDoorGroup();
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
