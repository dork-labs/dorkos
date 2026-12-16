/**
 * The curated catalog of first-party product-usage events DorkOS may send to
 * dorkos.ai (Plane 1, Tier 1 — anonymous, opt-in since ADR 260727-182651; ADR
 * 260713-143958 Phase 3).
 *
 * This module is the **single source of truth for event names and their exact
 * property shapes**. No event name lives anywhere else in the app: the server
 * usage-reporter builds events against these schemas, and the owned-ingest route
 * at `apps/site/src/app/api/telemetry/events/route.ts` validates with these same
 * schemas, so the two sides cannot drift (DOR-5001). Every event here also has an
 * entry in the telemetry registry (`./telemetry-registry`), which says who owns
 * it, why it is collected, and what the public /telemetry page shows.
 *
 * Design rules, enforced here:
 *   - Event names are snake_case `[object]_[verb]` (`app_started`,
 *     `session_created`).
 *   - Every event's property object is a **strict allowlist** — unknown
 *     properties are rejected, so a stray field (a path, a prompt, an email) can
 *     never ride along. This is the load-bearing half of the no-PII contract on
 *     the send side.
 *   - The wire envelope is `{ event, properties, distinctId, timestamp,
 *     dorkosVersion }`; a batch is `{ events: [...] }`. `distinctId` is the app's
 *     anonymous per-install `instanceId`, never a user id.
 *
 * @module telemetry-events
 */

import { z } from 'zod';

import {
  AgentApprovalAnsweredProperties,
  AgentApprovalRequestedProperties,
  AgentCreatedProperties,
  AgentPausedProperties,
  AgentTurnCompletedProperties,
  AppUpdatedProperties,
  ChatOpenedProperties,
  ConnectionGrantedProperties,
  ConnectionRemovedProperties,
  ExtensionInstalledProperties,
  McpServerAddedProperties,
  MessageSentProperties,
  OnboardingCompletedProperties,
  OnboardingStepCompletedProperties,
  RoomCreatedProperties,
  ScheduleCreatedProperties,
  ScheduleRunCompletedProperties,
  ServerRestartedProperties,
  TELEMETRY_RUNTIMES,
  TelemetryChoiceMadeProperties,
} from './telemetry-product-events.js';
import {
  WorkspaceSnapshotProperties,
  WorkspaceSnapshotWireProperties,
} from './telemetry-snapshot.js';

/** Maximum length for the free-form string properties carried by an event. */
const MAX_STRING_LEN = 64;

/**
 * The complete set of product-usage event names DorkOS may emit. Adding a name
 * here (with a matching property schema below) is the only way a new event can
 * exist. Kept as a `const` tuple so it doubles as the {@link TelemetryEventName}
 * union.
 */
export const TELEMETRY_EVENT_NAMES = [
  'app_started',
  'session_created',
  'first_run_completed',
  'instance_active',
  'workspace_snapshot',
  'app_updated',
  'onboarding_step_completed',
  'onboarding_completed',
  'telemetry_choice_made',
  'server_restarted',
  'agent_created',
  'agent_paused',
  'agent_approval_requested',
  'agent_approval_answered',
  'chat_opened',
  'room_created',
  'message_sent',
  'connection_granted',
  'connection_removed',
  'mcp_server_added',
  'extension_installed',
  'schedule_created',
  'schedule_run_completed',
  'agent_turn_completed',
] as const;

/** One of the curated {@link TELEMETRY_EVENT_NAMES}. */
export type TelemetryEventName = (typeof TELEMETRY_EVENT_NAMES)[number];

/**
 * Properties for `app_started`: emitted once when the DorkOS server boots.
 * `os` is the coarse platform-arch string (e.g. `darwin-arm64`);
 * `runtimesConfigured` is how many agent runtimes are enabled — a count, never
 * the runtime names, and never anything machine-identifying.
 */
export const AppStartedProperties = z
  .object({
    os: z.string().min(1).max(MAX_STRING_LEN),
    runtimesConfigured: z.number().int().min(0).max(64),
  })
  .strict();

/**
 * Properties for `session_created`: emitted once when a new agent session is
 * first bound to a runtime. Carries only which runtime owns the session, one
 * of `TELEMETRY_RUNTIMES` — never the cwd, prompt, agent name, or session id.
 */
export const SessionCreatedProperties = z
  .object({
    runtime: z.enum(TELEMETRY_RUNTIMES),
  })
  .strict();

/** The random part of an install ref: 12 lowercase base-36 characters. */
export const INSTALL_REF_TOKEN_PATTERN = /^[a-z0-9]{12}$/;

/** A campaign tag carried by an install ref: short, and only plain characters. */
export const INSTALL_REF_UTM_PATTERN = /^[a-z0-9_-]{1,32}$/;

/**
 * Properties for `first_run_completed`: emitted once per install, the first
 * time the usage channel is on after onboarding has finished (DOR-2862). All
 * three properties come from the install ref the dorkos.ai install command
 * carried, when it carried one (`@dorkos/shared/install-ref`): `installRef` is
 * the ref's random token, which names one copy of the install command and
 * nothing else; `utmSource` / `utmCampaign` are the first-touch campaign tags
 * shared by everyone who followed the same link. An install without a ref sends
 * the event with no properties.
 */
export const FirstRunCompletedProperties = z
  .object({
    installRef: z.string().regex(INSTALL_REF_TOKEN_PATTERN).length(12).optional(),
    utmSource: z.string().regex(INSTALL_REF_UTM_PATTERN).max(32).optional(),
    utmCampaign: z.string().regex(INSTALL_REF_UTM_PATTERN).max(32).optional(),
  })
  .strict();

/**
 * Properties for `instance_active`: emitted at most once per UTC day while
 * DorkOS runs with the usage channel on (DOR-2862). Carries nothing: the
 * envelope's anonymous `instanceId` and timestamp are the whole signal.
 */
export const InstanceActiveProperties = z.object({}).strict();

/**
 * The shared wire-envelope fields every event carries. `distinctId` is the
 * anonymous per-install `instanceId` (a UUID, not a user id); `timestamp` is an
 * ISO-8601 instant captured when the event occurred; `dorkosVersion` is the
 * emitting build.
 */
export const TELEMETRY_ENVELOPE_FIELDS = {
  distinctId: z.string().uuid().max(MAX_STRING_LEN),
  timestamp: z.string().datetime().max(MAX_STRING_LEN),
  dorkosVersion: z.string().min(1).max(MAX_STRING_LEN),
};

/**
 * The one property the usage reporter adds to every event at send time
 * (DOR-4989): `$process_person_profile: false` tells PostHog not to build a
 * person profile for the event, so anonymous usage stays anonymous, like the
 * crash and AI-run events. The reporter leaves it out only when this computer is
 * linked to an account AND `telemetry.linkAnalyticsToAccount` is on. Producers
 * never set it: {@link TelemetryEventInputSchema} does not accept it.
 */
const sendTimeUsageFields = {
  $process_person_profile: z.literal(false).optional(),
};

/**
 * One usage event's wire member: its name, its properties plus the send-time
 * field, and the envelope, strict at both levels.
 */
function usageWire<E extends string, P extends z.ZodRawShape>(
  event: E,
  properties: z.ZodObject<P>
) {
  return z.strictObject({
    event: z.literal(event),
    properties: properties.extend(sendTimeUsageFields).strict(),
    ...TELEMETRY_ENVELOPE_FIELDS,
  });
}

/** One usage event's caller-supplied member: its name and its properties. */
function usageInput<E extends string, P extends z.ZodRawShape>(
  event: E,
  properties: z.ZodObject<P>
) {
  return z.strictObject({ event: z.literal(event), properties });
}

/**
 * A single fully-enveloped telemetry event, discriminated on `event` so the
 * `properties` shape is correlated to the name at the type level. Strict at both
 * levels: unknown envelope keys and unknown property keys are both rejected.
 */
export const TelemetryEventSchema = z.discriminatedUnion('event', [
  z
    .object({
      event: z.literal('app_started'),
      properties: AppStartedProperties.extend(sendTimeUsageFields).strict(),
      ...TELEMETRY_ENVELOPE_FIELDS,
    })
    .strict(),
  z
    .object({
      event: z.literal('session_created'),
      properties: SessionCreatedProperties.extend(sendTimeUsageFields).strict(),
      ...TELEMETRY_ENVELOPE_FIELDS,
    })
    .strict(),
  z
    .object({
      event: z.literal('first_run_completed'),
      properties: FirstRunCompletedProperties.extend(sendTimeUsageFields).strict(),
      ...TELEMETRY_ENVELOPE_FIELDS,
    })
    .strict(),
  z
    .object({
      event: z.literal('instance_active'),
      properties: InstanceActiveProperties.extend(sendTimeUsageFields).strict(),
      ...TELEMETRY_ENVELOPE_FIELDS,
    })
    .strict(),
  // Its own send-time fields: `$process_person_profile` or, linked, a `$set` (DOR-5072).
  z
    .object({
      event: z.literal('workspace_snapshot'),
      properties: WorkspaceSnapshotWireProperties,
      ...TELEMETRY_ENVELOPE_FIELDS,
    })
    .strict(),
  // The core product events (DOR-5002), `./telemetry-product-events`.
  usageWire('app_updated', AppUpdatedProperties),
  usageWire('onboarding_step_completed', OnboardingStepCompletedProperties),
  usageWire('onboarding_completed', OnboardingCompletedProperties),
  usageWire('telemetry_choice_made', TelemetryChoiceMadeProperties),
  usageWire('server_restarted', ServerRestartedProperties),
  usageWire('agent_created', AgentCreatedProperties),
  usageWire('agent_paused', AgentPausedProperties),
  usageWire('agent_approval_requested', AgentApprovalRequestedProperties),
  usageWire('agent_approval_answered', AgentApprovalAnsweredProperties),
  usageWire('chat_opened', ChatOpenedProperties),
  usageWire('room_created', RoomCreatedProperties),
  usageWire('message_sent', MessageSentProperties),
  usageWire('connection_granted', ConnectionGrantedProperties),
  usageWire('connection_removed', ConnectionRemovedProperties),
  usageWire('mcp_server_added', McpServerAddedProperties),
  usageWire('extension_installed', ExtensionInstalledProperties),
  usageWire('schedule_created', ScheduleCreatedProperties),
  usageWire('schedule_run_completed', ScheduleRunCompletedProperties),
  usageWire('agent_turn_completed', AgentTurnCompletedProperties),
]);

/** A single fully-enveloped, registry-validated telemetry event. */
export type TelemetryEvent = z.infer<typeof TelemetryEventSchema>;

/** Maximum number of events accepted in one batch POST to the owned ingest. */
export const TELEMETRY_EVENT_BATCH_MAX = 100;

/**
 * A batch of events — the body shape POSTed to `/api/telemetry/events`. Bounded
 * so a single request can never carry an unbounded payload.
 */
export const TelemetryEventBatchSchema = z
  .object({
    events: z.array(TelemetryEventSchema).min(1).max(TELEMETRY_EVENT_BATCH_MAX),
  })
  .strict();

/** A registry-validated batch of telemetry events. */
export type TelemetryEventBatch = z.infer<typeof TelemetryEventBatchSchema>;

/**
 * The caller-supplied half of an event: just `event` + `properties`. The server
 * usage-reporter fills the envelope (`distinctId`, `timestamp`, `dorkosVersion`)
 * at send time, so producers only ever describe *what happened*. Strict, and
 * discriminated on `event` like {@link TelemetryEventSchema}.
 */
export const TelemetryEventInputSchema = z.discriminatedUnion('event', [
  z.object({ event: z.literal('app_started'), properties: AppStartedProperties }).strict(),
  z.object({ event: z.literal('session_created'), properties: SessionCreatedProperties }).strict(),
  z
    .object({ event: z.literal('first_run_completed'), properties: FirstRunCompletedProperties })
    .strict(),
  z.object({ event: z.literal('instance_active'), properties: InstanceActiveProperties }).strict(),
  z
    .object({ event: z.literal('workspace_snapshot'), properties: WorkspaceSnapshotProperties })
    .strict(),
  usageInput('app_updated', AppUpdatedProperties),
  usageInput('onboarding_step_completed', OnboardingStepCompletedProperties),
  usageInput('onboarding_completed', OnboardingCompletedProperties),
  usageInput('telemetry_choice_made', TelemetryChoiceMadeProperties),
  usageInput('server_restarted', ServerRestartedProperties),
  usageInput('agent_created', AgentCreatedProperties),
  usageInput('agent_paused', AgentPausedProperties),
  usageInput('agent_approval_requested', AgentApprovalRequestedProperties),
  usageInput('agent_approval_answered', AgentApprovalAnsweredProperties),
  usageInput('chat_opened', ChatOpenedProperties),
  usageInput('room_created', RoomCreatedProperties),
  usageInput('message_sent', MessageSentProperties),
  usageInput('connection_granted', ConnectionGrantedProperties),
  usageInput('connection_removed', ConnectionRemovedProperties),
  usageInput('mcp_server_added', McpServerAddedProperties),
  usageInput('extension_installed', ExtensionInstalledProperties),
  usageInput('schedule_created', ScheduleCreatedProperties),
  usageInput('schedule_run_completed', ScheduleRunCompletedProperties),
  usageInput('agent_turn_completed', AgentTurnCompletedProperties),
]);

/** The caller-supplied `{ event, properties }` half of a telemetry event. */
export type TelemetryEventInput = z.infer<typeof TelemetryEventInputSchema>;

// ============================================================================
// Feedback events (user-volunteered) — DOR-317, ADR 260713-143958 Phase 5
// ============================================================================
//
// Feedback is a MESSAGE a person deliberately writes and presses Send on — not
// passive telemetry. That deliberate act is itself the consent, so feedback is
// governed differently from the Tier 1 usage events above:
//
//   - It BYPASSES the `telemetry.usage` config channel, the Tier 1 first-run
//     notice gate, AND the `DO_NOT_TRACK` / `DORKOS_TELEMETRY_DISABLED` env kill
//     switches. Those controls govern *tracking* — data collected about a user
//     as a side effect of using the app. A person who types a bug report and
//     clicks Send has asked us to receive it; honoring DO_NOT_TRACK by silently
//     dropping their message would be a bug, not a privacy win. (The server-side
//     `feedback-reporter` therefore does no consent resolution at all — see
//     `apps/server/src/services/telemetry/reporters/feedback-reporter.ts`.)
//
//   - The no-PII invariant that governs the usage events above DOES NOT apply to
//     the volunteered fields here. `message` and `contact` are user-typed and
//     deliberately submitted, so they are the ONLY free-text this registry
//     permits. Every usage event stays a strict allowlist of enums/counts; only
//     feedback carries prose, and only because the user chose to send it. The
//     registry tests assert exactly this split.
//
// These events still ride the SAME owned ingest (`/api/telemetry/events`); they
// simply reach it through their own path (Transport.sendFeedback → server
// feedback-reporter, or the site form posting from the browser) rather than the
// buffered usage-reporter. The ingest validates them with these same schemas.

/**
 * Maximum length of a feedback `message`. Generous (a few paragraphs) because
 * this is deliberately-submitted prose, but still bounded so a single request
 * can never carry an unbounded payload.
 */
export const MAX_FEEDBACK_MESSAGE_LEN = 4000;

/** Maximum length of an optional `contact` string (fits any real email/handle). */
export const MAX_FEEDBACK_CONTACT_LEN = 254;

/**
 * Maximum length of the optional `route` context prop — the page the report was
 * filed from, **including an allowlisted query string** (e.g.
 * `/session?session=abc123`).
 *
 * The query half is carried on purpose (DOR-1960): `/session` alone says almost
 * nothing, while `/session?session=abc123` names the conversation the bug
 * happened in. But it is carried through a **closed allowlist**, not verbatim,
 * because DorkOS URLs are NOT all identifiers:
 *
 * - `/session` writes the resolved **absolute working directory** into `?dir=`
 *   on every navigation (`apps/client/src/router.tsx`, DOR-1836), and
 *   `?agentPath=` is a filesystem path too.
 * - `?prompt=`, `?message=` and `?seed=` carry **text the user typed to an
 *   agent** when a conversation is starting.
 * - `?q=` is the **search box** on both the roster and the marketplace.
 *
 * A `route` is stored in Neon, folded into a Linear issue, and sent as a
 * PostHog property, and — unlike the diagnostics bundle — it rides OUTSIDE the
 * Diagnostics consent toggle, because a coarse route always has. So passing the
 * query string through unfiltered would ship a home-directory path and a
 * half-typed prompt with every report anyone files.
 *
 * The allowlist, the reason each key is on it, and the keys deliberately left
 * off live in `apps/client/src/layers/features/feedback/lib/feedback-route.ts`.
 * This cap (which matches the site intake's own `MAX_ROUTE_LEN`) is the second
 * bound: the client appends only params that fit WHOLE, so a `route` never ends
 * mid-value or mid-percent-escape.
 */
export const MAX_FEEDBACK_ROUTE_LEN = 256;

/** Maximum length of an optional session id attached to a bug/idea submission. */
export const MAX_FEEDBACK_SESSION_ID_LEN = 128;

/**
 * Maximum length of an attached screenshot's `data:` URL (see
 * {@link FeedbackScreenshotSchema}). The image travels inline with the
 * submission rather than through a separate upload endpoint, so this is the
 * single bound on how large that inlined payload may be. 850,000 characters of
 * base64 is ~637 KB of image bytes — comfortably above the client's own 600 KB
 * post-compression ceiling, and chosen to sit under the site intake route's
 * 900,000-byte whole-body cap with room for the rest of the submission.
 */
export const MAX_FEEDBACK_SCREENSHOT_DATA_URL_LEN = 850_000;

/** Maximum length of the optional `reporterName` resolved from an authenticated session. */
export const MAX_REPORTER_NAME_LEN = 128;

/**
 * Maximum length of an opt-in, client-truncated session transcript excerpt
 * attached to a bug report (see {@link FeedbackSubmissionSchema}). Generous (a
 * few dozen turns) but still bounded so a single request can never carry an
 * unbounded transcript.
 */
export const MAX_TRANSCRIPT_LEN = 20_000;

/** Maximum length of an optional room id attached to a submission (DOR-2108). */
export const MAX_FEEDBACK_ROOM_ID_LEN = 128;

/**
 * How many of a room's latest messages a feedback report can carry (DOR-2108).
 * A room runs far longer than one chat and holds other people's words, so the
 * excerpt is the room's recent end, not its history. The dialog states this
 * number, so changing it changes what the person is told.
 */
export const ROOM_TRANSCRIPT_MAX_MESSAGES = 30;

/**
 * Whole-excerpt cap on a room transcript (DOR-2108). Set to the site intake's
 * own transcript cap (8,000) rather than {@link MAX_TRANSCRIPT_LEN}, because the
 * forwarder slices anything longer from the END, and a room excerpt keeps its
 * NEWEST messages when it runs long. At this size the forwarder's slice never
 * cuts, so what the preview shows is what arrives.
 */
export const ROOM_TRANSCRIPT_MAX_LEN = 8_000;

/**
 * Maximum length of the server-gathered, scrubbed log excerpt attached to a bug
 * report (see {@link FeedbackDiagnosticsSchema}). Built server-side only — the
 * client never sends this field, and never reads the log file directly.
 */
export const MAX_LOG_EXCERPT_LEN = 8_000;

/**
 * Maximum number of breadcrumbs a client may attach to a submission (see
 * {@link FeedbackDiagnosticsSchema}). Matches the client-side ring buffer's
 * capacity (`apps/client/src/layers/shared/lib/breadcrumbs.ts`).
 */
export const MAX_BREADCRUMBS = 50;

/** Maximum length of a single breadcrumb's `message`. */
export const MAX_BREADCRUMB_MESSAGE_LEN = 300;

/** Maximum number of runtime names a `clientReport` may list. */
export const MAX_CLIENT_REPORT_RUNTIMES = 16;

/**
 * Maximum length of a `clientReport`'s `browser` user-agent string. Longer than
 * {@link MAX_STRING_LEN} because a real user-agent runs 120-250 characters, and
 * the tail (the engine and platform tokens) is the half that identifies which
 * browser to reproduce in.
 */
export const MAX_CLIENT_REPORT_BROWSER_LEN = 300;

/**
 * The largest pixel extent accepted for a `clientReport` viewport dimension.
 * Bounds an adversarial payload; no real window is anywhere near it.
 */
export const MAX_CLIENT_REPORT_VIEWPORT_PX = 100_000;

/**
 * Maximum length of a `clientReport`'s short environment tags (`locale`,
 * `timezone`). Exported rather than left as the module-private
 * `MAX_STRING_LEN` so the client capture in
 * `apps/client/src/layers/shared/lib/client-environment.ts` bounds its reads
 * against this schema's own number instead of a hand-copied 64.
 */
export const MAX_CLIENT_REPORT_TAG_LEN = MAX_STRING_LEN;

/**
 * Which shell the app was running in when a report was filed: our own Electron
 * desktop app, or an ordinary browser tab. Answered client-side by
 * `isDesktopShell()` (`apps/client/src/layers/shared/lib/platform.ts`).
 */
export const FEEDBACK_SHELL_KINDS = ['desktop-app', 'browser'] as const;

/**
 * The window the report was filed from — CSS pixels plus the display's device
 * pixel ratio, so a layout bug that only reproduces at a given width (or only
 * on a HiDPI screen) is reproducible from the report alone.
 */
export const FeedbackViewportSchema = z
  .object({
    /** `window.innerWidth` in CSS pixels. */
    width: z.number().int().min(0).max(MAX_CLIENT_REPORT_VIEWPORT_PX),
    /** `window.innerHeight` in CSS pixels. */
    height: z.number().int().min(0).max(MAX_CLIENT_REPORT_VIEWPORT_PX),
    /** `window.devicePixelRatio` — 1 on a standard display, 2 on Retina. */
    devicePixelRatio: z.number().min(0).max(100),
  })
  .strict();

/**
 * One client-side signal captured in the moments before a bug report: a console
 * error/warning, a TanStack Query/Mutation failure, or a durable-stream
 * disconnect. Populated by the in-memory ring buffer at
 * `apps/client/src/layers/shared/lib/breadcrumbs.ts`; never persisted.
 */
export const BreadcrumbSchema = z
  .object({
    /** ISO-8601 instant the breadcrumb was captured. */
    at: z.string().datetime(),
    /** Which signal produced this breadcrumb. */
    kind: z.enum(['console_error', 'console_warn', 'query_error', 'sse_disconnect']),
    /** A short, already-truncated description of what happened. */
    message: z.string().max(MAX_BREADCRUMB_MESSAGE_LEN),
  })
  .strict();

/** A single captured {@link BreadcrumbSchema} entry. */
export type Breadcrumb = z.infer<typeof BreadcrumbSchema>;

/**
 * The bounded, allowlist-shaped diagnostics bundle a bug report may carry —
 * mirrors the existing `FeedbackReport`/`sanitizeFlags` pair (`@dorkos/shared/feedback`)
 * so nothing here can leak more than the GitHub issue path already shows the user.
 *
 * `clientReport` is required whenever `diagnostics` is present: it is the same
 * safe subset {@link import('./feedback.js').sanitizeFlags} already produces for
 * the GitHub path (version, platform, configured runtimes, on/off flags), just
 * riding the in-app submission instead of a URL. `breadcrumbs` and
 * `serverLogExcerpt` are both optional and gathered independently — the former
 * client-side, the latter server-side (see `getRecentLogExcerpt` in
 * `apps/server/src/lib/log-excerpt.ts`); the client never sends
 * `serverLogExcerpt` itself. `shellLogExcerpt` is the exception that proves that
 * rule: the desktop shell's log lives in the Electron main process, which the
 * server cannot read, so that one field travels from the client.
 *
 * The `viewport`/`browser`/`shell`/`theme`/`locale`/`timezone` fields (DOR-1960)
 * are the "what was on screen" half of the same bundle: everything triage needs
 * to reproduce a layout or rendering bug without a round-trip asking the
 * reporter. All six are optional so a client that predates them still validates.
 * They are environment facts, never content — there is deliberately no slot here
 * for a geolocation, a cwd, or a workspace path.
 */
export const FeedbackDiagnosticsSchema = z
  .object({
    /** The safe, allowlisted subset of the client's environment. */
    clientReport: z
      .object({
        version: z.string().max(MAX_STRING_LEN),
        platform: z.string().max(MAX_STRING_LEN),
        runtimes: z.array(z.string().max(MAX_STRING_LEN)).max(MAX_CLIENT_REPORT_RUNTIMES),
        flags: z.record(z.string(), z.union([z.boolean(), z.string().max(MAX_STRING_LEN)])),
        /** The reporting window's size and pixel density. */
        viewport: FeedbackViewportSchema.optional(),
        /** `navigator.userAgent`, capped — which browser build to reproduce in. */
        browser: z.string().max(MAX_CLIENT_REPORT_BROWSER_LEN).optional(),
        /** Whether this was our desktop app or an ordinary browser tab. */
        shell: z.enum(FEEDBACK_SHELL_KINDS).optional(),
        /** The color scheme actually in effect (`system` already resolved). */
        theme: z.enum(['light', 'dark']).optional(),
        /** `navigator.language`, e.g. `en-US` — formatting/RTL bugs need it. */
        locale: z.string().max(MAX_CLIENT_REPORT_TAG_LEN).optional(),
        /** IANA timezone, e.g. `America/Los_Angeles` — dates off by a day need it. */
        timezone: z.string().max(MAX_CLIENT_REPORT_TAG_LEN).optional(),
      })
      .strict(),
    /** Recent client-side signals leading up to the report, oldest first. */
    breadcrumbs: z.array(BreadcrumbSchema).max(MAX_BREADCRUMBS).optional(),
    /** A scrubbed, bounded slice of recent server logs. Server-attached only. */
    serverLogExcerpt: z.string().max(MAX_LOG_EXCERPT_LEN).optional(),
    /**
     * A scrubbed, bounded slice of the desktop shell's own log — the Electron
     * main process's `main.log`, minus the server child's forwarded output
     * (DOR-2045).
     *
     * **The one client-attached field in this bundle**, and deliberately so: the
     * server child does not run in the Electron main process and cannot see that
     * file at all, so the shell is the only process that can gather it. It
     * arrives already scrubbed and bounded by
     * `apps/desktop/src/main/shell-log-excerpt/index.ts`; this bound is the wire-level
     * mitigation for a field the server did not author.
     *
     * Absent everywhere but the desktop app, and absent on a desktop build older
     * than the bridge method that gathers it.
     */
    shellLogExcerpt: z.string().max(MAX_LOG_EXCERPT_LEN).optional(),
  })
  .strict();

/** A registry-validated {@link FeedbackDiagnosticsSchema} bundle. */
export type FeedbackDiagnostics = z.infer<typeof FeedbackDiagnosticsSchema>;

/**
 * The kind of feedback a `feedback_submitted` event carries. `idea` is modeled
 * separately as {@link FeatureRequestedProperties} (the `feature_requested`
 * event), so this enum covers only the two non-idea kinds.
 */
export const FEEDBACK_KINDS = ['feedback', 'bug'] as const;

/** One of the {@link FEEDBACK_KINDS}. */
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

/**
 * Properties for `feedback_submitted`: a person volunteered general feedback or
 * a bug report. `message` (and optional `contact`) are the ONLY free-text this
 * registry allows — deliberately submitted content, exempt from the no-PII
 * allowlist that governs the usage events above. `surface` says where the form
 * lived; `route`/`dorkosVersion` are best-effort context (absent from the site).
 * `reporterEmail`/`reporterName` are the requester's AUTHENTICATED identity,
 * resolved server-side from their verified session (ADR 260803-205037) — never
 * from a client-supplied field, and kept separate from `contact` ("typed by the
 * user" vs "resolved from their account") so downstream consumers can tell the
 * two apart.
 */
export const FeedbackSubmittedProperties = z
  .object({
    kind: z.enum(FEEDBACK_KINDS),
    message: z.string().min(1).max(MAX_FEEDBACK_MESSAGE_LEN),
    contact: z.string().min(1).max(MAX_FEEDBACK_CONTACT_LEN).optional(),
    surface: z.enum(['cockpit', 'site']),
    route: z.string().min(1).max(MAX_FEEDBACK_ROUTE_LEN).optional(),
    dorkosVersion: z.string().min(1).max(MAX_STRING_LEN).optional(),
    reporterEmail: z.string().min(1).max(MAX_FEEDBACK_CONTACT_LEN).optional(),
    reporterName: z.string().min(1).max(MAX_REPORTER_NAME_LEN).optional(),
  })
  .strict();

/**
 * Properties for `feature_requested`: the same shape as
 * {@link FeedbackSubmittedProperties} minus `kind` (the event name already says
 * this is a feature idea). `message`/`contact` carry the same volunteered-text
 * exemption; `reporterEmail`/`reporterName` carry the same server-resolved
 * identity exemption.
 */
export const FeatureRequestedProperties = z
  .object({
    message: z.string().min(1).max(MAX_FEEDBACK_MESSAGE_LEN),
    contact: z.string().min(1).max(MAX_FEEDBACK_CONTACT_LEN).optional(),
    surface: z.enum(['cockpit', 'site']),
    route: z.string().min(1).max(MAX_FEEDBACK_ROUTE_LEN).optional(),
    dorkosVersion: z.string().min(1).max(MAX_STRING_LEN).optional(),
    reporterEmail: z.string().min(1).max(MAX_FEEDBACK_CONTACT_LEN).optional(),
    reporterName: z.string().min(1).max(MAX_REPORTER_NAME_LEN).optional(),
  })
  .strict();

/** The feedback event names. */
export const FEEDBACK_EVENT_NAMES = ['feedback_submitted', 'feature_requested'] as const;

/** One of the {@link FEEDBACK_EVENT_NAMES}. */
export type FeedbackEventName = (typeof FEEDBACK_EVENT_NAMES)[number];

/**
 * The feedback event envelope. Lighter than the usage {@link TELEMETRY_ENVELOPE_FIELDS} on
 * purpose: `dorkosVersion` lives in `properties` (optional — the site has none),
 * and `distinctId` is a lenient pseudonymous id rather than a strict install
 * UUID, because the site form uses PostHog's own distinct id (or a random UUID)
 * while the cockpit uses the anonymous `instanceId`.
 */
const feedbackEnvelopeFields = {
  distinctId: z.string().min(1).max(200),
  timestamp: z.string().datetime(),
};

/**
 * A single fully-enveloped feedback event, discriminated on `event`. Strict at
 * both levels. Kept separate from {@link TelemetryEventSchema} so the free-text
 * exemption is isolated to feedback and the usage catalog stays allowlist-only.
 */
export const FeedbackEventSchema = z.discriminatedUnion('event', [
  z
    .object({
      event: z.literal('feedback_submitted'),
      properties: FeedbackSubmittedProperties,
      ...feedbackEnvelopeFields,
    })
    .strict(),
  z
    .object({
      event: z.literal('feature_requested'),
      properties: FeatureRequestedProperties,
      ...feedbackEnvelopeFields,
    })
    .strict(),
]);

/** A single fully-enveloped, registry-validated feedback event. */
export type FeedbackEvent = z.infer<typeof FeedbackEventSchema>;

/**
 * An opt-in screenshot attached to a submission, carried inline as a `data:`
 * URL (feedback-attachments decision 2). The image rides WITH the submission —
 * client → local server → site intake — rather than being uploaded separately
 * first; the site is what hands the bytes to Linear's own asset store, so
 * nothing here ever becomes a second blob store of our own.
 *
 * The `data:` prefix is matched, not merely assumed: the three encodings are
 * the ones the client's compression step can produce (WebP preferred, PNG/JPEG
 * fallbacks), and pinning them keeps an arbitrary `data:text/html` or an
 * unbounded `data:` of any other type out of a field that ends up embedded in a
 * Linear issue.
 */
export const FeedbackScreenshotSchema = z
  .object({
    /** `data:image/(webp|png|jpeg);base64,<payload>` — bounded, opt-in, never auto-attached. */
    dataUrl: z
      .string()
      .regex(/^data:image\/(webp|png|jpeg);base64,/)
      .max(MAX_FEEDBACK_SCREENSHOT_DATA_URL_LEN),
  })
  .strict();

/** An attached screenshot, per {@link FeedbackScreenshotSchema}. */
export type FeedbackScreenshot = z.infer<typeof FeedbackScreenshotSchema>;

/**
 * Longest CSS selector a pointed-at element may carry (see
 * {@link FeedbackElementSchema}). The client stops building a selector past this
 * length, because past it the selector has stopped being something a person can
 * read. Mirrored by hand as `MAX_ELEMENT_SELECTOR_LEN` in the site's intake route.
 */
export const MAX_FEEDBACK_ELEMENT_SELECTOR_LEN = 240;

/**
 * Longest `data-slot` or `data-testid` value a pointed-at element may carry. The
 * names the codebase writes are a few words long; a value past this is not one
 * of them, and the client leaves it out rather than cutting it. Mirrored by hand
 * as `MAX_ELEMENT_NAME_LEN` in the site's intake route.
 */
export const MAX_FEEDBACK_ELEMENT_NAME_LEN = 128;

/**
 * Longest accessible name a pointed-at element may carry: the words a person
 * sees on it ("Set up a daily run"). The client trims to about 40 characters;
 * this is the wire's bound. Mirrored by hand as `MAX_ELEMENT_LABEL_LEN` in the
 * site's intake route.
 */
export const MAX_FEEDBACK_ELEMENT_LABEL_LEN = 80;

/**
 * The one element a person pointed at while writing the report (DOR-2232).
 *
 * Its own field rather than lines written into `message`: the message is the
 * person's words, and the Linear title is built from its first line. When the
 * element rode in the message, a report with no words at all could be sent, and
 * five of six such reports were titled `Element: [data-testid="message-list"]`.
 * The site renders this under the message in the issue body, never in the title.
 *
 * `selector` is a CSS selector short enough to paste into a devtools console;
 * `slot` and `testId` are the nearest `data-slot` / `data-testid` at or above the
 * element, when it has them; `label` is its accessible name, the words a person
 * sees on it (DOR-2232 review: a chip named only by its ancestor's slot read as
 * "App shell"). All four come from the rendered DOM only, and `label` is never a
 * form field's value.
 */
export const FeedbackElementSchema = z
  .object({
    selector: z.string().min(1).max(MAX_FEEDBACK_ELEMENT_SELECTOR_LEN),
    slot: z.string().min(1).max(MAX_FEEDBACK_ELEMENT_NAME_LEN).optional(),
    testId: z.string().min(1).max(MAX_FEEDBACK_ELEMENT_NAME_LEN).optional(),
    label: z.string().min(1).max(MAX_FEEDBACK_ELEMENT_LABEL_LEN).optional(),
  })
  .strict();

/** A pointed-at element, per {@link FeedbackElementSchema}. */
export type FeedbackElement = z.infer<typeof FeedbackElementSchema>;

/**
 * The client→server feedback submission payload: what a cockpit form hands to
 * {@link import('./transport.js').Transport.sendFeedback} (and what the server
 * `POST /api/feedback` route validates). The server fills the rest — `surface`,
 * `distinctId`, `timestamp`, `dorkosVersion`, and (when a session is verified)
 * the reporter's identity — so a producer only ever describes *what the person
 * wrote and observed*.
 *
 * `kind` here includes `idea` (which maps to a `feature_requested` event); the
 * two non-idea kinds map to `feedback_submitted`. The fields beyond
 * `kind`/`message`/`contact`/`route` are new plumbing (feedback-pipeline spec
 * Part 1): `sessionId` names the session a transcript excerpt would come from;
 * `element` names the one element the person pointed at (see
 * {@link FeedbackElementSchema}, DOR-2232);
 * `diagnostics` is the bounded client/server diagnostics bundle; `transcriptExcerpt`
 * and `screenshot` are opt-in attachments the dialog lets the user
 * preview and remove before sending; `includeServerLogs` is how the client asks
 * the server to gather and attach a scrubbed log excerpt (see
 * {@link FeedbackDiagnosticsSchema.serverLogExcerpt}) — the client never reads
 * the log file itself; `includeTranscript` is the parallel opt-in that asks the
 * server to gather and attach a bounded, scrubbed `transcriptExcerpt` from
 * `sessionId` (gathered server-side, mirroring `serverLogExcerpt` — the client
 * never truncates or scrubs the transcript itself), or from `roomId` when the
 * report was written in a room (DOR-2108: that room's latest messages, read as
 * the reporter, so a room they are not in yields nothing; `roomThroughSeq` is the
 * last message the preview showed, so a message that lands after it is never
 * sent unseen); `anonymous` is the dialog's
 * "Send anonymously" flag — when `true`, the route skips the server-side
 * identity lookup even for a verified session, so no `reporterEmail`/
 * `reporterName` is attached (the pseudonymous `instanceId` still rides along).
 */
export const FeedbackSubmissionSchema = z
  .object({
    kind: z.enum(['feedback', 'bug', 'idea']),
    message: z.string().min(1).max(MAX_FEEDBACK_MESSAGE_LEN),
    contact: z.string().min(1).max(MAX_FEEDBACK_CONTACT_LEN).optional(),
    route: z.string().min(1).max(MAX_FEEDBACK_ROUTE_LEN).optional(),
    sessionId: z.string().min(1).max(MAX_FEEDBACK_SESSION_ID_LEN).optional(),
    roomId: z.string().min(1).max(MAX_FEEDBACK_ROOM_ID_LEN).optional(),
    roomThroughSeq: z.number().int().min(1).optional(),
    diagnostics: FeedbackDiagnosticsSchema.optional(),
    transcriptExcerpt: z.string().max(MAX_TRANSCRIPT_LEN).optional(),
    screenshot: FeedbackScreenshotSchema.optional(),
    element: FeedbackElementSchema.optional(),
    includeServerLogs: z.boolean().optional(),
    includeTranscript: z.boolean().optional(),
    anonymous: z.boolean().optional(),
  })
  .strict();

/**
 * What the feedback dialog's room preview shows (DOR-2108): the exact excerpt a
 * send would attach, and the `seq` of its newest message. A send hands that
 * `seq` back as `roomThroughSeq`, so nothing that lands after the preview is
 * sent unseen. `throughSeq` is `null` when there is nothing to show.
 */
export interface RoomTranscriptPreview {
  text: string;
  throughSeq: number | null;
}

/** The submission payload a client sends to `POST /api/feedback`. */
export type FeedbackSubmission = z.infer<typeof FeedbackSubmissionSchema>;

/** The kind selectable in a feedback form: the two feedback kinds plus `idea`. */
export type FeedbackSubmissionKind = FeedbackSubmission['kind'];

/**
 * Cockpit-visible lifecycle status for a tracked feedback submission
 * (feedback-pipeline Part 4, decision 260803-205035). Mirrors
 * `apps/site`'s `feedback_submission.status` column — `received` is the row's
 * initial state before Linear ever sees it; the rest are written back by the
 * Linear webhook via `lib/feedback/linear-status-map.ts`'s translation table,
 * never a literal mirror of Linear's own states.
 */
export const FEEDBACK_TRACKING_STATUSES = [
  'received',
  'triaged',
  'in_progress',
  'shipped',
  'closed',
] as const;

/** One of the {@link FEEDBACK_TRACKING_STATUSES}. */
export type FeedbackTrackingStatus = (typeof FEEDBACK_TRACKING_STATUSES)[number];

/**
 * One row of "what this install has sent the DorkOS team, and where it
 * stands" — the wire shape `GET /api/feedback/mine` (site) returns, the
 * server's `GET /api/feedback/mine` proxy forwards unchanged, and
 * `Transport.listMyFeedback()` resolves to for the cockpit's "Feedback &
 * requests" tracking view. Deliberately includes `message` (the reporter's
 * own text) but never contact, reporter identity, or Linear ids/urls — those
 * stay team-private regardless of who is asking (see the site route's module
 * doc for the full reasoning).
 */
export interface FeedbackListItem {
  /** The `feedback_submission` row id — also the public `/feedback/[id]` tracking id. */
  id: string;
  /** One of {@link FeedbackSubmissionKind}. */
  kind: FeedbackSubmissionKind;
  /** The reporter's own submitted text. */
  message: string;
  /** One of {@link FeedbackTrackingStatus}. */
  status: FeedbackTrackingStatus;
  /** ISO-8601 instant the submission was received. */
  createdAt: string;
  /** The DorkOS version the fix/feature shipped in, present once `status` is `shipped`. */
  shippedVersion?: string;
  /** Whether a screenshot was attached (design-decisions.md §7's attachment hint). */
  hasScreenshot: boolean;
  /** Whether a session transcript excerpt was attached (design-decisions.md §7's attachment hint). */
  hasTranscript: boolean;
}

/**
 * Envelope context the sender fills in around a {@link FeedbackSubmission}.
 */
export interface FeedbackEventContext {
  /** Where the form lived. */
  surface: 'cockpit' | 'site';
  /** Pseudonymous sender id: the app `instanceId`, or a site distinct id/UUID. */
  distinctId: string;
  /** ISO-8601 instant the feedback was submitted. */
  timestamp: string;
  /** Emitting DorkOS build, when known (the cockpit has one; the site does not). */
  dorkosVersion?: string;
  /**
   * The requester's identity, resolved SERVER-SIDE from their verified session —
   * never from a client-supplied field (ADR 260803-205037). `undefined` when
   * auth is off or no session exists, which is the common case today.
   */
  identity?: {
    /** The Better Auth user id that owns the session. Not sent in the event. */
    userId: string;
    /** Attached as `reporterEmail`, when present. */
    email: string;
    /** Attached as `reporterName`, when present. */
    name: string;
  };
}

/**
 * Build a fully-enveloped {@link FeedbackEvent} from a submission plus its
 * context. The single place the `kind → event name` mapping lives for
 * the server feedback reporter: `idea` → `feature_requested`; `feedback`/`bug` →
 * `feedback_submitted` (carrying `kind`).
 *
 * Only `message`/`contact`/`route`/`dorkosVersion`/`reporterEmail`/`reporterName`
 * ride the built event — `sessionId`, `roomId`, `diagnostics`, `transcriptExcerpt`,
 * `screenshot`, `element`, `includeServerLogs`, `includeTranscript`, and `anonymous`
 * are NOT part of the PostHog wire shape (they have no property slot on
 * {@link FeedbackSubmittedProperties} /
 * {@link FeatureRequestedProperties}); this stays the narrow metrics event, not
 * the durable record the site's richer intake route (a later PR) builds from the
 * full submission.
 *
 * The result is NOT validated here (callers that need a guarantee run it through
 * {@link FeedbackEventSchema}); this is a pure shape builder.
 *
 * @param submission - The user-typed `{ kind, message, contact?, route? }` (plus
 *   the newer opt-in fields, ignored by this builder).
 * @param context - The `surface`/`distinctId`/`timestamp`/`dorkosVersion`/`identity` envelope.
 */
export function buildFeedbackEvent(
  submission: FeedbackSubmission,
  context: FeedbackEventContext
): FeedbackEvent {
  const { kind, message, contact, route } = submission;
  const { surface, distinctId, timestamp, dorkosVersion, identity } = context;

  // Only include optional props when present so the strict schema is satisfied
  // (an explicit `undefined` key would still fail `.strict()` on some paths).
  const shared = {
    message,
    surface,
    ...(contact ? { contact } : {}),
    ...(route ? { route } : {}),
    ...(dorkosVersion ? { dorkosVersion } : {}),
    ...(identity?.email ? { reporterEmail: identity.email } : {}),
    ...(identity?.name ? { reporterName: identity.name } : {}),
  };

  if (kind === 'idea') {
    return {
      event: 'feature_requested',
      properties: shared,
      distinctId,
      timestamp,
    };
  }
  return {
    event: 'feedback_submitted',
    properties: { kind, ...shared },
    distinctId,
    timestamp,
  };
}

// ===========================================================================
// Exception events (crash reporting) — ADR 260713-143958 Phase 6, DOR-318
//
// A DOCUMENTED CARVE-OUT from the `[object]_[verb]` convention above: the
// PostHog-native `$exception` event. Its `$`-prefixed name and property keys
// (`$exception_list`, `$exception_level`, `$process_person_profile`) are what
// PostHog Error Tracking expects on the wire, so we mirror that shape verbatim
// rather than renaming it into our convention. These events ride the SAME owned
// ingest and envelope as the Tier 1 usage events above, but are gated by the
// separate Tier 2 error-reporting opt-in (`telemetry.errorReporting`), not the
// Tier 1 notice gate. The scrubbed payload is built by `@dorkos/shared/
// error-report` (`buildExceptionEvent`); this section is only the wire schema.
// Kept self-contained so it validates independently of the usage union.
// ===========================================================================

/** Max stack-frame filename / function length (repo-relative paths can exceed the 64-char cap). */
const MAX_FRAME_STRING_LEN = 1024;

/** Max stack depth accepted in one `$exception` (bounds an adversarial payload). */
const MAX_STACK_FRAMES = 200;

/**
 * What an exception's `type` may be: an error class name such as `TypeError`,
 * up to 128 characters. The sender sends `Error` for any other name, so a
 * name a caller filled with a path or a message never leaves (DOR-5001).
 */
export const EXCEPTION_TYPE_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]{0,127}$/;

/**
 * One scrubbed stack frame in PostHog's `raw` stacktrace shape: structural
 * location only — never source lines, never locals, never an absolute path. The
 * scrubber in `error-report.ts` guarantees `filename` is repo-relative.
 */
const ExceptionStackFrameSchema = z
  .object({
    /** Frame language/platform tag, e.g. `node:javascript` or `web:javascript`. */
    platform: z.string().min(1).max(MAX_STRING_LEN),
    /** Repo-relative filename (never absolute, never a home dir). */
    filename: z.string().max(MAX_FRAME_STRING_LEN),
    /** Function name, or `<anonymous>`. */
    function: z.string().max(MAX_FRAME_STRING_LEN),
    lineno: z.number().int().min(0).optional(),
    colno: z.number().int().min(0).optional(),
    /** Whether the frame is DorkOS/app code (vs a dependency under node_modules). */
    in_app: z.boolean(),
  })
  .strict();

/** One exception in `$exception_list`: type + (always-empty) value + a raw stacktrace. */
const ExceptionValueSchema = z
  .object({
    /** The error class name (e.g. `TypeError`); see {@link EXCEPTION_TYPE_PATTERN}. */
    type: z.string().regex(EXCEPTION_TYPE_PATTERN).max(128),
    /** Always the empty string — the raw message is never sent (see buildErrorEvent). */
    value: z.literal(''),
    /** PostHog exception mechanism metadata. */
    mechanism: z.object({ handled: z.boolean(), synthetic: z.boolean() }).strict(),
    /** The raw (pre-scrubbed, no source-map) stacktrace. */
    stacktrace: z
      .object({
        type: z.literal('raw'),
        frames: z.array(ExceptionStackFrameSchema).max(MAX_STACK_FRAMES),
      })
      .strict(),
  })
  .strict();

/**
 * Strict allowlist of a `$exception` event's properties. `$process_person_profile`
 * is pinned `false` so crash events never create a PostHog person (anonymous by
 * construction); `surface`/`release`/`environment`/`os` mirror the old
 * `ErrorEvent` fields so crashes stay filterable.
 */
export const ExceptionEventPropertiesSchema = z
  .object({
    $exception_list: z.array(ExceptionValueSchema).min(1).max(10),
    $exception_level: z.literal('error'),
    $process_person_profile: z.literal(false),
    surface: z.string().min(1).max(MAX_STRING_LEN),
    release: z.string().min(1).max(MAX_STRING_LEN),
    environment: z.string().min(1).max(MAX_STRING_LEN),
    os: z.string().min(1).max(MAX_STRING_LEN),
  })
  .strict();

/** The `$exception` event property bag (built by `error-report.ts`'s mapper). */
export type ExceptionEventProperties = z.infer<typeof ExceptionEventPropertiesSchema>;

/**
 * A single fully-enveloped `$exception` event — the crash-report wire shape.
 * Shares {@link TELEMETRY_ENVELOPE_FIELDS} (`distinctId`/`timestamp`/`dorkosVersion`) with
 * the usage events, so it POSTs to the same `/api/telemetry/events` batch
 * endpoint; the site route validates it against this same
 * schema and forwards it to PostHog Error Tracking.
 */
export const ExceptionEventSchema = z
  .object({
    event: z.literal('$exception'),
    properties: ExceptionEventPropertiesSchema,
    ...TELEMETRY_ENVELOPE_FIELDS,
  })
  .strict();

/** A registry-validated, fully-enveloped `$exception` crash event. */
export type ExceptionEvent = z.infer<typeof ExceptionEventSchema>;

// ===========================================================================
// AI-run metadata events — ADR 260713-143958 Phase 7, DOR-319
//
// ANOTHER DOCUMENTED CARVE-OUT from the `[object]_[verb]` convention, exactly
// like `$exception` above: the PostHog-native `$ai_generation` event. Its
// `$`-prefixed name and property keys (`$ai_model`, `$ai_provider`,
// `$ai_input_tokens`, `$ai_output_tokens`, `$ai_latency`, `$ai_total_cost_usd`,
// `$ai_trace_id`, `$process_person_profile`) are what PostHog's LLM-analytics
// dashboards expect on the wire, so we mirror that shape verbatim rather than
// renaming it into our convention.
//
// This is the Tier 2 half of Plane 2 (ADR 260713-143958): one event per
// completed runtime turn carrying ONLY non-content metadata — model, provider
// (the runtime id), token counts, wall-clock latency, and cost. It is METADATA
// ONLY: never a prompt, never code, never a path, never session content. It
// rides the SAME owned ingest and envelope as the Tier 1 usage events, but is
// gated by its OWN opt-in consent channel (`telemetry.aiMetadata`, default
// FALSE), independent of `telemetry.usage`. `$process_person_profile: false`
// keeps it anonymous (no PostHog person) even though the anonymous per-install
// `instanceId` rides along as `distinctId`. Kept self-contained so it validates
// independently of the usage union. See `services/telemetry/ai-metadata.ts`
// (span harvest) and `services/telemetry/reporters/ai-metadata-reporter.ts` (the sender).
// ===========================================================================

/**
 * The runtime ids an `$ai_generation` event may name as `$ai_provider`. A turn
 * from any other runtime (the test runtime, say) is dropped, never sent.
 */
export const AI_PROVIDER_RUNTIMES = ['claude-code', 'codex', 'opencode', 'doe'] as const;

/**
 * Strict allowlist of a `$ai_generation` event's properties — metadata only.
 * Every field is a model name, a coarse provider id, a token count, a duration,
 * or a cost; there is NO key a prompt, a path, or any content could ride on.
 * This allowlist IS the send-side no-content contract for the AI bridge.
 *
 * Property names match PostHog's LLM-observability canonical shape so their
 * built-in dashboards (Users / Traces / Costs) render without extra mapping:
 *   - `$ai_trace_id`: an ephemeral, random per-turn UUID (opaque correlation id,
 *     never derived from content). PostHog requires it on every AI event.
 *   - `$ai_parent_id`: on a sampled turn only, the same UUID, so the generation
 *     sits under that turn's `$ai_trace` (`./telemetry-ai-trace`).
 *   - `$ai_provider`: the DorkOS runtime id, one of {@link AI_PROVIDER_RUNTIMES}.
 *   - `$ai_model`: the answering model, when the runtime reports one.
 *   - `$ai_input_tokens` / `$ai_output_tokens`: turn totals, when known.
 *   - `$ai_latency`: wall-clock turn duration in SECONDS (PostHog's unit).
 *   - `$ai_total_cost_usd`: the runtime's reported turn cost, when known.
 *   - `$process_person_profile: false`: pinned, so the event never creates a
 *     PostHog person (anonymous by construction, mirroring `$exception`).
 */
export const AiGenerationEventPropertiesSchema = z
  .object({
    $ai_trace_id: z.string().uuid().max(MAX_STRING_LEN),
    // On a sampled turn, the trace it hangs under (DOR-5005): the same UUID.
    $ai_parent_id: z.string().uuid().max(MAX_STRING_LEN).optional(),
    $ai_provider: z.enum(AI_PROVIDER_RUNTIMES),
    // The one free string here: whatever model id the runtime reports, capped
    // at 64 characters. Allowed because AI run summaries are a separate opt-in.
    $ai_model: z.string().min(1).max(MAX_STRING_LEN).optional(),
    $ai_input_tokens: z.number().int().min(0).optional(),
    $ai_output_tokens: z.number().int().min(0).optional(),
    $ai_latency: z.number().min(0),
    $ai_total_cost_usd: z.number().min(0).optional(),
    $process_person_profile: z.literal(false),
  })
  .strict();

/** The `$ai_generation` event property bag (built by the AI-metadata reporter). */
export type AiGenerationEventProperties = z.infer<typeof AiGenerationEventPropertiesSchema>;

/**
 * A single fully-enveloped `$ai_generation` event — the AI-run-metadata wire
 * shape. Shares {@link TELEMETRY_ENVELOPE_FIELDS} (`distinctId`/`timestamp`/`dorkosVersion`)
 * with the usage events, so it POSTs to the same `/api/telemetry/events` batch
 * endpoint; the site route validates it against this same
 * schema and forwards it to PostHog's LLM analytics.
 */
export const AiGenerationEventSchema = z
  .object({
    event: z.literal('$ai_generation'),
    properties: AiGenerationEventPropertiesSchema,
    ...TELEMETRY_ENVELOPE_FIELDS,
  })
  .strict();

/** A registry-validated, fully-enveloped `$ai_generation` metadata event. */
export type AiGenerationEvent = z.infer<typeof AiGenerationEventSchema>;
