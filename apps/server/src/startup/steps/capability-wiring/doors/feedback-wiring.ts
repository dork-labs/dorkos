/**
 * What the feedback capabilities run on (DOR-4978): this install's own reports from the site, and
 * the excerpts, identity lookup and forwarder a sent report uses. Wired here, at the composition
 * root, so the telemetry code reads no room and no chat itself.
 *
 * @module startup/steps/capability-wiring/doors/feedback-wiring
 */
import type { CapabilityDeps } from '../../../../services/core/capabilities/capability-definition.js';
import { resolveDorkHome } from '../../../../lib/dork-home.js';
import { getRecentLogExcerpt } from '../../../../lib/log-excerpt.js';
import { getSessionTranscriptExcerpt } from '../../../../lib/transcript-excerpt.js';
import { SERVER_VERSION } from '../../../../lib/version.js';
import { getRoomTranscriptExcerpt } from '../../../../services/rooms/messages/room-transcript-excerpt.js';
import { feedbackHistoryDeps } from '../../../../services/telemetry/reporters/feedback-history-capability.js';
import {
  resolveFeedbackIdentity,
  sendFeedback,
} from '../../../../services/telemetry/reporters/feedback-reporter.js';

/** The feedback capabilities' deps, on every server. */
export const feedbackDoorDeps = {
  feedbackHistoryDeps,
  feedbackSendDeps: {
    identityOf: resolveFeedbackIdentity,
    serverLog: getRecentLogExcerpt,
    chatExcerpt: getSessionTranscriptExcerpt,
    roomExcerpt: getRoomTranscriptExcerpt,
    send: (submission, identity) =>
      sendFeedback({
        submission,
        dorkHome: resolveDorkHome(),
        dorkosVersion: SERVER_VERSION,
        identity,
      }),
  },
} satisfies Pick<CapabilityDeps, 'feedbackHistoryDeps' | 'feedbackSendDeps'>;
