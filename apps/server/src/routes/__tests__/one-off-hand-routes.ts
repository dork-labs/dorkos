/**
 * The hand routes `one-off-doors.test.ts` compares the mount's answers with, rebuilt as they were
 * (`git show 5bf5f01396:apps/server/src/routes/search.ts`, `…/feedback.ts` and `…/lan-access.ts`).
 *
 * @module routes/__tests__/one-off-hand-routes
 */
import { Hono } from 'hono';
import { problem, readJsonBody, validationProblem } from '@dorkos/http-kit';
import { FeedbackSubmissionSchema } from '@dorkos/shared/telemetry-events';

import type { ApiEnv } from '../../http/api-chain.js';
import { memberGateForRoute, memberMayAtRoute } from '../../http/member-gate.js';
import { honoRequestFacts } from '../../http/request-facts.js';
import { readQuery } from '../../http/request-query.js';
import { presentsAgentIdentity } from '../../lib/http/agent-identity-header.js';
import { LAN_ACCESS_UNSUPPORTED_MESSAGE } from '../../services/core/lan-access/index.js';
import {
  namedRouteAction,
  type GateMember,
} from '../../services/core/member-checks/member-gate.js';
import { getRoomService } from '../../services/rooms/index.js';
import { readableSessionIds } from '../../services/record/audit/session-visibility.js';
import type { SearchScope } from '../../services/search/index.js';
import type { FeedbackSendDeps } from '../../services/telemetry/reporters/feedback-send-capability.js';
import { readerOfRequest } from '../audit-reader.js';
import { feedbackReaderOf } from '../feedback-reader.js';
import { runFrontDoorWrite } from '../front-door-step-up.js';
import { resolveCallerViewer } from '../room-caller.js';
import { sendRoomError } from '../room-error-response.js';
import { handNetworkRefusal } from './settings-door-routes.js';

/** What the hand routes read and call. */
interface HandRouteDeps {
  /** The search index's answer. */
  readonly answer: (
    scope: SearchScope,
    query: unknown
  ) => { ok: true; response: object } | { ok: false; detail: string };
  /** How a report is gathered and sent. */
  readonly send: FeedbackSendDeps;
  /** Where network access stands. */
  readonly status: () => { supported: boolean };
}

/**
 * The deleted hand routes, as they were.
 *
 * @param deps - What they read and call, shared with the capabilities under test.
 */
export function deletedHandRoutes({ answer, send, status }: HandRouteDeps): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  router.get('/search', (c) => {
    const facts = honoRequestFacts(c);
    let member: GateMember | undefined;
    try {
      const rooms = getRoomService();
      const caller = resolveCallerViewer(facts, 'read', 'search');
      const action = namedRouteAction('search.all_sessions');
      const gate = memberGateForRoute(c, 'GET /api/search', action);
      if (gate instanceof Response) return gate;
      member = gate.member;
      const sessions: SearchScope['sessions'] = presentsAgentIdentity(facts)
        ? { readable: (ids) => readableSessionIds(readerOfRequest(facts), ids) }
        : memberMayAtRoute(c, member, 'search.all_sessions');
      const found = answer({ rooms: rooms.searchScope(caller.viewer()), sessions }, readQuery(c));
      if (!found.ok) return problem(c, 'invalid_request', { detail: found.detail });
      return c.json(found.response);
    } catch (err) {
      return sendRoomError(c, err, 'GET /api/search', () =>
        memberMayAtRoute(c, member, 'rooms.see_error_detail')
      );
    }
  });
  router.post('/feedback', async (c) => {
    const facts = honoRequestFacts(c);
    if (presentsAgentIdentity(facts)) {
      return problem(c, 'person_only', {
        detail: 'Only a person can send feedback. Ask them to send it.',
      });
    }
    const parsed = FeedbackSubmissionSchema.safeParse(readJsonBody(c));
    if (!parsed.success) return validationProblem(c, parsed.error);
    const user = c.get('user');
    const identity =
      user && !parsed.data.anonymous ? await send.identityOf(user.userId) : undefined;
    const reader = parsed.data.roomId ? feedbackReaderOf(facts) : undefined;
    const excerpt = reader && (await send.roomExcerpt(parsed.data.roomId!, reader));
    const submission = { ...parsed.data, ...(excerpt && { transcriptExcerpt: excerpt.text }) };
    return c.json(await send.send(submission, identity));
  });
  // Opening network access: `git show 5bf5f01396:apps/server/src/routes/lan-access.ts`.
  router.post('/lan-access', async (c) => {
    const refusal = handNetworkRefusal(c);
    if (refusal) return refusal;
    if (!status().supported) {
      return problem(c, 'lan_access_unsupported', { detail: LAN_ACCESS_UNSUPPORTED_MESSAGE });
    }
    return runFrontDoorWrite(c, {
      kind: 'lan-access.enable',
      target: 'network-access',
      input: { enabled: true },
      reason: 'Let devices on your network open DorkOS.',
      subject: 'Network access',
      run: async () => c.json({}),
    });
  });
  return router;
}
