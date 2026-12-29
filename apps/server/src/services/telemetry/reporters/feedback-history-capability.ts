/**
 * This install's own feedback reports, as the capability the mount serves on
 * `GET /api/feedback/mine` (feedback-pipeline Part 4, DOR-4978): the "Your reports"
 * tracking view, read from the DorkOS feedback site through this server so the app
 * never makes a cross-origin request itself.
 *
 * Anyone the session gate let in may read it, as on the hand route, which asked
 * nobody who was calling; an agent reads it through `dorkos call` and gets no MCP
 * tool for it. A site that cannot be read answers `502 upstream_unavailable` with
 * the hand route's sentence ({@link FEEDBACK_HISTORY_TOOL_REFUSALS}). Sending a
 * report is `feedback.create` (`feedback-send-capability.ts`), beside it in the domain;
 * the room preview stays a hand route (`routes/feedback.ts`).
 *
 * The site read is wired in by the composition layer (`feedbackHistoryDeps`).
 *
 * @module services/telemetry/reporters/feedback-history-capability
 */
import { z } from 'zod';
import {
  FEEDBACK_TRACKING_STATUSES,
  FeedbackSubmissionSchema,
} from '@dorkos/shared/telemetry-events';
import type { FeedbackListItem } from '@dorkos/shared/telemetry-events';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
  type CapabilityDomain,
} from '../../core/capabilities/capability-definition.js';
import { logger, logError } from '../../../lib/logger.js';
import { resolveDorkHome } from '../../../lib/dork-home.js';
import { listMyFeedback } from './feedback-reporter.js';
import { feedbackSendDepsOf, sendFeedbackCapability } from './feedback-send-capability.js';

/** What the report list reads. */
interface FeedbackHistoryDeps {
  /** This install's reports from the feedback site; rejects when the site can't be read. */
  readonly list: () => Promise<FeedbackListItem[]>;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** This install's own feedback reports, on `/api/feedback/mine` (DOR-4978). */
    feedbackHistoryDeps?: FeedbackHistoryDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
function feedbackHistoryDepsOf(deps: CapabilityDeps): FeedbackHistoryDeps {
  if (!deps.feedbackHistoryDeps) throw new Error('The feedback reports are unavailable.');
  return deps.feedbackHistoryDeps;
}

/** The sentence a site that cannot be read answers with, as the hand route said it. */
const SITE_UNREACHABLE = 'Couldn’t reach the feedback service.';

/** The report list's tool code, with the hand route's problem code and sentence. */
export const FEEDBACK_HISTORY_TOOL_REFUSALS = {
  FEEDBACK_SITE_UNREACHABLE: { code: 'upstream_unavailable', detail: SITE_UNREACHABLE },
} as const;

/** Mirrors `FeedbackListItem`: the reporter's own words, never contact details or ticket ids. */
const FeedbackListItemSchema = z
  .object({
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
  })
  .openapi('FeedbackListItem');

/** `feedback.list_mine`: the reports this install sent, and where each stands. */
const listMyFeedbackCapability = defineCapability({
  id: 'feedback.list_mine',
  title: 'List the reports this install sent',
  description:
    'This install’s own reports and where each stands, newest first, read from the DorkOS ' +
    'feedback site for the app. The site answers at most 200. A site that could not be read ' +
    'answers `502 upstream_unavailable`.',
  tier: 'observe',
  area: null,
  areaNote: 'reading the reports this install sent, as the app’s Your reports view shows them',
  input: z.object({}),
  output: z.array(FeedbackListItemSchema),
  surfaces: { http: { method: 'get', path: '/api/feedback/mine' } },
  invoke: async (deps) => {
    try {
      return await feedbackHistoryDepsOf(deps).list();
    } catch (err) {
      logger.warn('[Feedback] Failed to read feedback history', logError(err));
      throw new CapabilityToolError({ code: 'FEEDBACK_SITE_UNREACHABLE', error: SITE_UNREACHABLE });
    }
  },
});

/** This install's feedback reports, sent and read back, on every server. */
export const feedbackDomain: CapabilityDomain = {
  name: 'feedback',
  assertDeps: (deps) => {
    feedbackHistoryDepsOf(deps);
    feedbackSendDepsOf(deps);
  },
  capabilities: [listMyFeedbackCapability, sendFeedbackCapability],
};

/** The real reader for {@link feedbackDomain}: this install's own reports, from the site. */
export const feedbackHistoryDeps = {
  list: () => listMyFeedback({ dorkHome: resolveDorkHome() }),
};
