/**
 * Sending a report to the DorkOS team, as the capability the mount serves on `POST /api/feedback`
 * (DOR-317, ADR 260713-143958 Phase 5; identity and diagnostics per ADR 260803-205037; DOR-4978):
 * a message the person deliberately wrote (general feedback, a bug or an idea), forwarded to the
 * feedback site with the forwarder's honest `{ ok }`, so the app can say what happened.
 *
 * Deliberately independent of the telemetry consent channel and its environment switches: pressing
 * Send IS the consent (see the feedback-reporter and `@dorkos/shared/telemetry-events`).
 *
 * **Only a person sends a report (DOR-3506).** A caller presenting an agent token, whether or not
 * it verifies, is refused `403 person_only`. An agent pressing Send would attach a room it is in,
 * or a chat's transcript, with no person involved. Agents that want to help someone report
 * something hand them a link instead (`feedback_draft`), which sends nothing. The refusal comes
 * before the report is checked, so it says nothing about the body: the declared input takes any
 * fields, and the handler reads them through `FeedbackSubmissionSchema` after it. A program's key
 * is refused on both doors before this runs, whatever its level (`lib/program-reach/key-writes.ts`).
 *
 * Who sent it is the signed-in account (`context.userId`), never a field of the body. The room is
 * read as the reporter (`callerFacts: ['feedbackReader']`), and a reporter nobody can resolve
 * sends the report without it. A network sign-in may send one (`handler-rules`, with no rule of its
 * own). No MCP tool. The path's body may be 2 MB (`feedbackBodyRule`, `routes/feedback.ts`);
 * `/invoke` keeps the app-wide 1 MB.
 *
 * The excerpts, the identity lookup and the forwarder are wired in by the composition layer
 * (`startup/steps/capability-wiring/doors/feedback-wiring.ts`).
 *
 * @module services/telemetry/reporters/feedback-send-capability
 */
import { z } from 'zod';
import { FeedbackSubmissionSchema, type FeedbackSubmission } from '@dorkos/shared/telemetry-events';

import {
  CapabilityToolError,
  defineCapability,
  type CapabilityDeps,
} from '../../core/capabilities/capability-definition.js';
import type { RoomViewer } from '../../core/member-checks/member-gate.js';
import { quietly, QUIET_FAILURE_ERRORS } from '../../../lib/http/quiet-failure.js';
import type { FeedbackIdentity } from './feedback-reporter.js';

/** What sending a report reads and calls. */
export interface FeedbackSendDeps {
  /** The signed-in reporter's name and email, for an account id. */
  readonly identityOf: (userId: string) => Promise<FeedbackIdentity | undefined>;
  /** A scrubbed, bounded excerpt of this server's log. */
  readonly serverLog: () => Promise<string | undefined>;
  /** A scrubbed, bounded excerpt of one chat. */
  readonly chatExcerpt: (sessionId: string) => Promise<string | undefined>;
  /** A scrubbed, bounded excerpt of one room, read as the reporter. */
  readonly roomExcerpt: (
    roomId: string,
    reader: RoomViewer,
    throughSeq?: number
  ) => Promise<{ readonly text: string } | undefined>;
  /** Forward the report to the feedback site. */
  readonly send: (
    submission: FeedbackSubmission,
    identity: FeedbackIdentity | undefined
  ) => Promise<{ ok: boolean }>;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** Sending a report, on `POST /api/feedback` (DOR-4978). */
    feedbackSendDeps?: FeedbackSendDeps;
  }
}

/**
 * The deps, or a fault: the domain is composed only with them.
 *
 * @param deps - The registry's deps.
 */
export function feedbackSendDepsOf(deps: CapabilityDeps): FeedbackSendDeps {
  if (!deps.feedbackSendDeps) throw new Error('Sending feedback is unavailable.');
  return deps.feedbackSendDeps;
}

/** What an agent asking to send a report hears. */
const PERSON_SENDS_FEEDBACK = 'Only a person can send feedback. Ask them to send it.';

/** One field as documented, but taken whatever it holds: the handler judges the report. */
const asSent = (field: z.ZodType) => z.union([field, z.unknown()]).optional();

const fields = FeedbackSubmissionSchema.shape;

/** The report as it arrives. A body that is not an object is one with no fields. */
const FeedbackInputSchema = z.preprocess(
  (body) => (typeof body === 'object' && body !== null && !Array.isArray(body) ? body : {}),
  z
    .object({
      kind: asSent(fields.kind).describe('Required. What sort of report it is.'),
      message: asSent(fields.message).describe('Required. What the person wrote.'),
      contact: asSent(fields.contact).describe('How to reach them, if they said.'),
      route: asSent(fields.route).describe('Where in the app they were.'),
      sessionId: asSent(fields.sessionId).describe('The chat an excerpt would come from.'),
      roomId: asSent(fields.roomId).describe('The room an excerpt would come from.'),
      roomThroughSeq: asSent(fields.roomThroughSeq).describe(
        'The newest room message the preview showed. Nothing later is sent.'
      ),
      diagnostics: asSent(fields.diagnostics).describe('The app’s own details for a bug.'),
      transcriptExcerpt: asSent(fields.transcriptExcerpt).describe(
        'Ignored: DorkOS gathers the excerpt itself.'
      ),
      screenshot: asSent(fields.screenshot).describe('An attached picture.'),
      element: asSent(fields.element).describe('The one element the person pointed at.'),
      includeServerLogs: asSent(fields.includeServerLogs).describe(
        'Add a cleaned excerpt of the server log, for a bug.'
      ),
      includeTranscript: asSent(fields.includeTranscript).describe(
        'Add a cleaned excerpt of the chat or room.'
      ),
      anonymous: asSent(fields.anonymous).describe('Leave out who sent it.'),
    })
    .catchall(z.unknown())
);

/**
 * Fold a scrubbed server-log excerpt into a bug report that asked for one. It needs the
 * `diagnostics` the app always attaches to a bug: there is nothing to attach a log to otherwise.
 */
async function withServerLogExcerpt(
  { serverLog }: FeedbackSendDeps,
  submission: FeedbackSubmission
): Promise<FeedbackSubmission> {
  const { kind, includeServerLogs, diagnostics } = submission;
  if (kind !== 'bug' || !includeServerLogs || !diagnostics) return submission;
  const serverLogExcerpt = await serverLog();
  if (!serverLogExcerpt) return submission;
  return { ...submission, diagnostics: { ...diagnostics, serverLogExcerpt } };
}

/**
 * Fold a bounded, scrubbed excerpt into a report whose conversation chip is on. A report written
 * in a room carries `roomId` and gets that one room's latest messages, read as the reporter
 * (DOR-2108); otherwise a `sessionId` gets that chat's. Nothing readable leaves it unchanged.
 */
async function withTranscriptExcerpt(
  { chatExcerpt, roomExcerpt }: FeedbackSendDeps,
  submission: FeedbackSubmission,
  readerOf: () => RoomViewer | undefined
): Promise<FeedbackSubmission> {
  const { includeTranscript, roomId, roomThroughSeq, sessionId } = submission;
  if (!includeTranscript) return submission;
  let transcriptExcerpt: string | undefined;
  if (roomId) {
    const reader = readerOf();
    // Held to the newest message the preview showed, when it was opened.
    transcriptExcerpt = reader && (await roomExcerpt(roomId, reader, roomThroughSeq))?.text;
  } else if (sessionId) {
    transcriptExcerpt = await chatExcerpt(sessionId);
  }
  return transcriptExcerpt ? { ...submission, transcriptExcerpt } : submission;
}

/**
 * Strip the two fields the SERVER is the sole author of (`transcriptExcerpt` and
 * `diagnostics.serverLogExcerpt`) before the gather steps, which only overwrite on a hit: without
 * this a client's own unscrubbed value would survive a miss.
 *
 * **`diagnostics.shellLogExcerpt` is the one deliberate exception** (DOR-2045). It is the desktop
 * shell's own `main.log`, in the Electron main process: this server is a child of that process and
 * cannot see the file, so the shell gathers it and the app carries it. A page can so put up to
 * `MAX_LOG_EXCERPT_LEN` characters of its own choosing into a report a person deliberately sent;
 * the schema's bound is the mitigation, and that person writes the message beside it.
 */
function stripServerAuthoredFields(submission: FeedbackSubmission): FeedbackSubmission {
  const { transcriptExcerpt: _clientTranscript, diagnostics, ...rest } = submission;
  if (!diagnostics) return rest;
  const { serverLogExcerpt: _clientServerLog, ...safeDiagnostics } = diagnostics;
  return { ...rest, diagnostics: safeDiagnostics };
}

/** `feedback.create`: send what the person wrote to the DorkOS team. */
export const sendFeedbackCapability = defineCapability({
  id: 'feedback.create',
  title: 'Send a report to the DorkOS team',
  description:
    'Sends what the person wrote: general feedback, a bug or an idea. Only a person sends one; ' +
    'pressing Send is their consent. Who sent it comes from who is signed in, never from the ' +
    'body, and not at all when `anonymous` is set. DorkOS itself adds the chat or room excerpt ' +
    'and the server log a bug asked for. The body may be up to 2 MB, for an attached screenshot. ' +
    'A report that could not be delivered is still a `200`, with `ok: false`.',
  tier: 'act',
  area: null,
  areaNote: 'the person’s own report; every agent is refused',
  input: FeedbackInputSchema,
  output: z.object({ ok: z.boolean() }),
  surfaces: {
    http: { method: 'post', path: '/api/feedback', callerFacts: ['feedbackReader'] },
  },
  network: 'handler-rules',
  httpErrors: {
    ...QUIET_FAILURE_ERRORS,
    400: { description: '`invalid_request`: the report fails its checks.' },
    403: {
      description: '`person_only`: an agent token or an API key came with the request.',
      says: { PERSON_SENDS_FEEDBACK: { code: 'person_only', detail: PERSON_SENDS_FEEDBACK } },
    },
  },
  invoke: async (deps, input, context) => {
    const request = context.request;
    // With no request behind it (in-process), nobody pressed Send.
    if (!request || context.identity || context.agentIdentityPresented) {
      throw new CapabilityToolError({
        code: 'PERSON_SENDS_FEEDBACK',
        error: PERSON_SENDS_FEEDBACK,
      });
    }
    const report = FeedbackSubmissionSchema.parse(input);
    return quietly('feedback.create', async () => {
      const send = feedbackSendDepsOf(deps);
      // Skipped entirely for "Send anonymously": the one path that withholds a known identity.
      const identity =
        context.userId !== undefined && !report.anonymous
          ? await send.identityOf(context.userId)
          : undefined;
      const inbound = await withServerLogExcerpt(send, stripServerAuthoredFields(report));
      const submission = await withTranscriptExcerpt(send, inbound, () =>
        request.callerFacts?.feedbackReader?.()
      );
      return send.send(submission, identity);
    });
  },
});
