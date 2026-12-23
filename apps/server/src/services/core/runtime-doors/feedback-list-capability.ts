/**
 * The "Your reports" list as a capability the mount serves on `GET /api/feedback/mine`, where its
 * hand route was (DOR-4978): this install's own reports and where each stands, read from the
 * DorkOS feedback site.
 *
 * Any caller past the session gate reads it, as before: it names no person and carries no
 * credential. A site that cannot be read answers the hand route's own `502` and sentence
 * ({@link ownRefusals}), never the site's words, which stay in the log. The read is wired in by the
 * composition layer (`feedbackListDeps`, `listMyFeedback` in the telemetry reporters), so this
 * module imports no telemetry code. No MCP surface.
 *
 * @module services/core/runtime-doors/feedback-list-capability
 */
import { z } from 'zod';
import {
  FEEDBACK_TRACKING_STATUSES,
  FeedbackSubmissionSchema,
  type FeedbackListItem,
} from '@dorkos/shared/telemetry-events';

import {
  defineCapability,
  ownRefusals,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../capabilities/capability-definition.js';
import { logger, logError } from '../../../lib/logger.js';

/** What the list reads. */
interface FeedbackListDeps {
  /** This install's own reports, newest first; throws when the site can't be read. */
  readonly list: () => Promise<FeedbackListItem[]>;
}

declare module '../capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** The "Your reports" list, on `GET /api/feedback/mine` (DOR-4978). */
    feedbackListDeps?: FeedbackListDeps;
  }
}

/**
 * The deps, or a fault until boot hands them over.
 *
 * @param deps - The registry's deps.
 */
function feedbackListDepsOf(deps: CapabilityDeps): FeedbackListDeps {
  if (!deps.feedbackListDeps) throw new Error('The feedback list is unavailable.');
  return deps.feedbackListDeps;
}

/** Mirrors `FeedbackListItem`: the reporter's own words, never contact details or ticket ids. */
const FeedbackListItemSchema = z.object({
  id: z.string().describe('The report’s id, also its public tracking page’s.'),
  kind: FeedbackSubmissionSchema.shape.kind,
  message: z.string().describe('The words the reporter sent.'),
  status: z.enum(FEEDBACK_TRACKING_STATUSES),
  createdAt: z.string().describe('When it arrived, ISO 8601.'),
  shippedVersion: z
    .string()
    .optional()
    .describe('The DorkOS version it shipped in, once `status` is `shipped`.'),
  hasScreenshot: z.boolean(),
  hasTranscript: z.boolean(),
});

/** The list's own refusal, as its hand route answered it. */
export const FEEDBACK_LIST_REFUSALS = ownRefusals({
  FEEDBACK_SITE_UNREACHABLE: {
    status: 502,
    code: 'upstream_unavailable',
    detail: 'Couldn’t reach the feedback service.',
    when: 'the feedback site could not be read',
  },
});

/** `feedback.list_mine`: this install's own reports. */
const listMineCapability = defineCapability({
  id: 'feedback.list_mine',
  title: 'List the reports this install sent',
  description:
    'This install’s own reports and where each stands, newest first, read from the DorkOS ' +
    'feedback site for the app. The site answers at most 200.',
  tier: 'observe',
  area: null,
  areaNote: 'this install’s own reports to the DorkOS team, which name no person',
  input: z.object({}),
  output: z.array(FeedbackListItemSchema),
  surfaces: { http: { method: 'get', path: '/api/feedback/mine' } },
  httpErrors: FEEDBACK_LIST_REFUSALS.httpErrors,
  invoke: async (deps) => {
    const { list } = feedbackListDepsOf(deps);
    try {
      return await list();
    } catch (err) {
      logger.warn('[Feedback] Failed to read feedback history', logError(err));
      throw FEEDBACK_LIST_REFUSALS.refuse('FEEDBACK_SITE_UNREACHABLE');
    }
  },
});

/** The feedback list, on every server as its hand route was. */
export const feedbackListDomain: CapabilityDomain = {
  name: 'feedback',
  capabilities: [listMineCapability],
};
