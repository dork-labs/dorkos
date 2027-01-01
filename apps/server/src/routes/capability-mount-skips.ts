/**
 * The hand middleware a capability's route on the mount may pass by, each row
 * with how many middlewares it covers and why they have nothing to do there
 * (`capability-http.ts` checks both when the app is built).
 *
 * @module routes/capability-mount-skips
 */
import { LOCAL_BROWSER_MOUNT_DOORS } from './local-browser-mount-doors.js';

/** One row of {@link SKIPPABLE_MIDDLEWARE}. */
export interface MiddlewareSkip {
  /** How many middlewares on the row's pattern register after the mount on the full app. */
  readonly covers: number;
  /** Why they have nothing to do for the capability. */
  readonly why: string;
}

/** A row covering `count` middlewares, and why. */
const covers = (count: number, why: string): MiddlewareSkip => ({ covers: count, why });

/** Why a connection capability may skip the connector groups' migration gates (one per group). */
const CONNECTOR_GATE_FOLDED_IN =
  'The capability declares the connector-store precheck, which answers the same 503 first.';

/** Why a notification door may skip its group's owner check for any other path. */
const NOTIFICATION_OWNER =
  'The capability runs the account-decision bar, the same check with the same answers.';

/** Why a canvas document's doors may skip the document group's catch-all. */
const CANVAS_DOCS_CATCH_ALL =
  'The catch-all answers only a path no route serves; the body limit is a chain rule, run first.';

/** Why the task reads may skip the task step-up middleware. */
const TASK_STEP_UP_WRITES_ONLY = 'The task step-up asks only before a write, and this is a read.';

/** Why the chat reads (`session/reads/session-read-capabilities.ts`) may skip the session read guard. */
const SESSION_READS_FOLD_THE_GUARD =
  'The chat reads fold the session read guard in: an agent gets 404 for a chat it may not read.';

/** Why the doors that start or shape a turn (`runtime-doors/chat-turns/`) may skip the session read guard. */
const CHAT_TURNS_FOLD_THE_GUARD =
  'The call folds the session read guard in, ahead of its own checks: an agent gets 404 for a chat it may not read.';

/** Why a chat's settings and its open (`runtime-doors/chat-writes/`) may skip the session read guard. */
const CHAT_WRITES_FOLD_THE_GUARD =
  'The call folds the session read guard in, ahead of its own checks: an agent gets 404 for a chat it may not read.';

/** Why a door that declares the session read guard itself may skip it. */
const READ_GUARD_DECLARED =
  'It declares `http.sessionReadGuard`, so the mount asks the same guard before anything else: an agent gets 404 for a chat it may not read.';

/**
 * Why an extension door may take `/api/extensions/media/<verb>`: an extension
 * called `media` keeps its own doors, as on the hand routes, which the video
 * route is mounted after on purpose (`http/hono-api.ts`).
 */
const EXTENSION_ID_BEFORE_MEDIA =
  'The video route answers only a ticket, and is mounted after the extension routes on purpose.';

/**
 * Hand middleware a capability path may skip, keyed `METHOD /path skips ALL
 * /pattern` (Hono paths), each with how many middlewares it covers and why they
 * have nothing to do there. Every other middleware registered after the mount
 * on a capability path refuses the app, and so does one more than a row states
 * (`assertNoCapabilityRouteCollisions`). An app that mounts fewer groups may
 * hold fewer; a test on the full app checks each number exactly. Add one only
 * when the middleware could never act on the path; otherwise fold its check
 * into the capability.
 *
 * The number is a count, not an identity: it does not change when one
 * middleware is swapped for another on the same pattern, or when what one does
 * is edited. Whoever changes a middleware listed here reads its rows again.
 *
 * @internal Exported for testing.
 */
export const SKIPPABLE_MIDDLEWARE: Readonly<Record<string, MiddlewareSkip>> = Object.freeze({
  'GET /api/sessions/running skips ALL /api/sessions/:id/*': covers(
    1,
    'The session read guard acts only on a session id, and `running` is not one.'
  ),
  'GET /api/sessions/:sessionId/runs skips ALL /api/sessions/:id/*': covers(
    1,
    '`runs.chat_runs` folds the session read guard in: an agent gets 404 for a chat it may not read.'
  ),
  'GET /api/sessions/:sessionId/tree skips ALL /api/sessions/:id/*': covers(
    1,
    '`work-graph.chat_tree` folds the session read guard in: an agent gets 404 for a chat it may not read.'
  ),
  'GET /api/sessions/:sessionId/work skips ALL /api/sessions/:id/*': covers(
    1,
    '`work-graph.chat_work` folds the session read guard in: an agent gets 404 for a chat it may not read.'
  ),
  'GET /api/sessions/:sessionId/runtime-type skips ALL /api/sessions/:id/*': covers(
    1,
    SESSION_READS_FOLD_THE_GUARD
  ),
  'GET /api/sessions/:sessionId/settings skips ALL /api/sessions/:id/*': covers(
    1,
    SESSION_READS_FOLD_THE_GUARD
  ),
  // The turn controls fold the guard in too (`runtime-doors/turn-control-capabilities.ts`).
  'POST /api/sessions/:sessionId/interrupt skips ALL /api/sessions/:id/*': covers(
    1,
    SESSION_READS_FOLD_THE_GUARD
  ),
  'DELETE /api/sessions/:sessionId/tasks/:taskId skips ALL /api/sessions/:id/*': covers(
    1,
    SESSION_READS_FOLD_THE_GUARD
  ),
  'POST /api/sessions/:sessionId/background-stops skips ALL /api/sessions/:id/*': covers(
    1,
    SESSION_READS_FOLD_THE_GUARD
  ),
  'GET /api/sessions/:sessionId/queue skips ALL /api/sessions/:id/*': covers(
    1,
    SESSION_READS_FOLD_THE_GUARD
  ),
  // Sending a message, and changing what waits there (`runtime-doors/chat-turns/`).
  'POST /api/sessions/:sessionId/messages skips ALL /api/sessions/:id/*': covers(
    1,
    CHAT_TURNS_FOLD_THE_GUARD
  ),
  'PATCH /api/sessions/:sessionId/queue/:messageId skips ALL /api/sessions/:id/*': covers(
    1,
    CHAT_TURNS_FOLD_THE_GUARD
  ),
  'DELETE /api/sessions/:sessionId/queue/:messageId skips ALL /api/sessions/:id/*': covers(
    1,
    CHAT_TURNS_FOLD_THE_GUARD
  ),
  'POST /api/sessions/:sessionId/queue/:messageId/steer skips ALL /api/sessions/:id/*': covers(
    1,
    CHAT_TURNS_FOLD_THE_GUARD
  ),
  // A runtime's own command, a widget click, and an answer to what the chat waits on.
  'POST /api/sessions/:sessionId/command-intents/:intent skips ALL /api/sessions/:id/*': covers(
    1,
    CHAT_TURNS_FOLD_THE_GUARD
  ),
  'POST /api/sessions/:sessionId/ui-action skips ALL /api/sessions/:id/*': covers(
    1,
    CHAT_TURNS_FOLD_THE_GUARD
  ),
  'POST /api/sessions/:sessionId/answers skips ALL /api/sessions/:id/*': covers(
    1,
    CHAT_TURNS_FOLD_THE_GUARD
  ),
  // A chat continued on another runtime folds it in too (`runtime-doors/runtime-move-capabilities.ts`).
  'GET /api/sessions/:sessionId/continue-on-runtime skips ALL /api/sessions/:id/*': covers(
    1,
    SESSION_READS_FOLD_THE_GUARD
  ),
  'POST /api/sessions/:sessionId/continue-on-runtime skips ALL /api/sessions/:id/*': covers(
    1,
    SESSION_READS_FOLD_THE_GUARD
  ),
  'GET /api/sessions/:sessionId/links skips ALL /api/sessions/:id/*': covers(
    1,
    SESSION_READS_FOLD_THE_GUARD
  ),
  // The chat-window doors (`runtime-doors/chat-window-capabilities.ts`).
  'GET /api/sessions/daily-counts skips ALL /api/sessions/:id/*': covers(
    1,
    'The session read guard acts only on a session id, and `daily-counts` is not one.'
  ),
  'GET /api/sessions/pending-interactions skips ALL /api/sessions/:id/*': covers(
    1,
    'The session read guard acts only on a session id, and `pending-interactions` is not one.'
  ),
  // The chat itself and the recent list (`runtime-doors/chat-read-capabilities.ts`).
  'GET /api/sessions/:sessionId skips ALL /api/sessions/:id/*': covers(
    1,
    SESSION_READS_FOLD_THE_GUARD
  ),
  'GET /api/sessions/recent skips ALL /api/sessions/:id/*': covers(
    1,
    'The session read guard acts only on a session id, and `recent` is not one.'
  ),
  // A tool server's app (`runtime-doors/chat-doors/chat-app-resource-capability.ts`).
  'POST /api/sessions/:sessionId/mcp-app/resource skips ALL /api/sessions/:id/*': covers(
    1,
    SESSION_READS_FOLD_THE_GUARD
  ),
  'POST /api/sessions/:sessionId/stream-health skips ALL /api/sessions/:id/*': covers(
    1,
    '`sessions.report_stream_health` folds the session read guard in: an agent gets 404 for a chat it may not read.'
  ),
  'PATCH /api/sessions/:sessionId skips ALL /api/sessions/:id/*': covers(
    1,
    CHAT_WRITES_FOLD_THE_GUARD
  ),
  'POST /api/sessions/:sessionId/opened skips ALL /api/sessions/:id/*': covers(
    1,
    CHAT_WRITES_FOLD_THE_GUARD
  ),
  // Forking, reloading plugins, Switch now and what a preview page reported (`runtime-doors/chat-doors/`).
  'POST /api/sessions/:sessionId/fork skips ALL /api/sessions/:id/*': covers(
    1,
    SESSION_READS_FOLD_THE_GUARD
  ),
  'POST /api/sessions/:sessionId/reload-plugins skips ALL /api/sessions/:id/*': covers(
    1,
    SESSION_READS_FOLD_THE_GUARD
  ),
  'POST /api/sessions/:sessionId/process/switch skips ALL /api/sessions/:id/*': covers(
    1,
    SESSION_READS_FOLD_THE_GUARD
  ),
  'POST /api/sessions/:sessionId/devtools/ingest skips ALL /api/sessions/:id/*': covers(
    1,
    SESSION_READS_FOLD_THE_GUARD
  ),
  'POST /api/sessions/:sessionId/devtools/action skips ALL /api/sessions/:id/*': covers(
    1,
    SESSION_READS_FOLD_THE_GUARD
  ),
  // A chat's own reads fold it in too (`runtime-doors/chat-detail-capabilities.ts`).
  'GET /api/sessions/:sessionId/chat-messages skips ALL /api/sessions/:id/*': covers(
    1,
    SESSION_READS_FOLD_THE_GUARD
  ),
  'GET /api/sessions/:sessionId/limit-history skips ALL /api/sessions/:id/*': covers(
    1,
    SESSION_READS_FOLD_THE_GUARD
  ),
  'GET /api/sessions/:sessionId/continue-options skips ALL /api/sessions/:id/*': covers(
    1,
    'The session read guard acts only on an agent, and `sessions.get_continue_options` is a person’s: every agent is refused before it runs.'
  ),
  // A chat's canvas, and going on, waiting or cancelling when its account ran out, declare the
  // guard, which the mount runs first.
  ...Object.fromEntries(
    [
      'GET /api/sessions/:sessionId/canvas',
      'POST /api/sessions/:sessionId/canvas',
      'GET /api/sessions/:sessionId/canvas/:documentId',
      'PATCH /api/sessions/:sessionId/canvas/:documentId',
      'DELETE /api/sessions/:sessionId/canvas/:documentId',
      'POST /api/sessions/:sessionId/canvas/:documentId/editing',
      'POST /api/sessions/:sessionId/continue',
      'DELETE /api/sessions/:sessionId/continue',
      'POST /api/sessions/:sessionId/wait',
    ].map((door) => [`${door} skips ALL /api/sessions/:id/*`, covers(1, READ_GUARD_DECLARED)])
  ),
  // `askForPersonBeforeTaskWrite` asks for the step-up only before a write; these are reads.
  // The connector store's migration gate is folded in (`http.precheck: 'connector-store'`).
  'GET /api/connectors/agent-requests/:requestId/authentication-flows/:flowId skips ALL /api/connectors/*':
    covers(2, CONNECTOR_GATE_FOLDED_IN),
  'GET /api/connectors/usage/operator skips ALL /api/connectors/*': covers(
    2,
    CONNECTOR_GATE_FOLDED_IN
  ),
  'GET /api/connectors/spending skips ALL /api/connectors/*': covers(2, CONNECTOR_GATE_FOLDED_IN),
  'PUT /api/connectors/spending/limit skips ALL /api/connectors/*': covers(
    2,
    CONNECTOR_GATE_FOLDED_IN
  ),
  'PUT /api/connectors/spending/prices/:toolkit skips ALL /api/connectors/*': covers(
    2,
    CONNECTOR_GATE_FOLDED_IN
  ),
  'POST /api/connectors/agent-requests/:requestId/decision skips ALL /api/connectors/*': covers(
    2,
    CONNECTOR_GATE_FOLDED_IN
  ),
  'POST /api/connectors/agent-requests/:requestId/authentication-flows skips ALL /api/connectors/*':
    covers(2, CONNECTOR_GATE_FOLDED_IN),
  'GET /api/connectors/every-agent-grants skips ALL /api/connectors/*': covers(
    2,
    CONNECTOR_GATE_FOLDED_IN
  ),
  'GET /api/connectors/agents/:agentId/connections skips ALL /api/connectors/*': covers(
    2,
    CONNECTOR_GATE_FOLDED_IN
  ),
  'GET /api/connectors/sessions/:sessionId/connections skips ALL /api/connectors/*': covers(
    2,
    CONNECTOR_GATE_FOLDED_IN
  ),
  'GET /api/connectors/reviews skips ALL /api/connectors/*': covers(2, CONNECTOR_GATE_FOLDED_IN),
  'GET /api/connectors/connections skips ALL /api/connectors/*': covers(
    2,
    CONNECTOR_GATE_FOLDED_IN
  ),
  'DELETE /api/connectors/connections/:connectionId skips ALL /api/connectors/*': covers(
    2,
    CONNECTOR_GATE_FOLDED_IN
  ),
  // The account bucket's connector doors (DOR-4978, DOR-5645) fold the same gate in.
  ...Object.fromEntries(
    [
      'GET /api/connectors/connections/:connectionId/disconnect-impact',
      'DELETE /api/connectors/connections/:connectionId/listing',
      'DELETE /api/connectors/connections/:connectionId/every-agent',
      'POST /api/connectors/connections/:connectionId/pause',
      'GET /api/connectors/authentication-flows/:flowId',
      'GET /api/connectors/reviews/:reviewRequestId',
      'PATCH /api/connectors/connections/:connectionId',
      'GET /api/connectors/access-changes',
      'POST /api/connectors/reconciliation/revisions',
      'GET /api/connectors/access-changes/:changeId',
      'GET /api/connectors/connections/:connectionId/writes-back',
      'PUT /api/connectors/connections/:connectionId/writes-back',
      'DELETE /api/connectors/holds/:holdId',
      'POST /api/connectors/reviews',
      'GET /api/connectors/mini-app-access',
      'DELETE /api/connectors/mini-app-access/:approvalId',
      'PUT /api/connectors/sessions/:sessionId/connections/:connectionId',
      'GET /api/connectors/connections/:connectionId/exclusions',
      'PUT /api/connectors/connections/:connectionId/exclusions/:agentId',
      'DELETE /api/connectors/connections/:connectionId/exclusions/:agentId',
      'GET /api/connectors/connections/:connectionId/agent-allowances',
      'PUT /api/connectors/connections/:connectionId/agent-allowances/:agentId',
      'DELETE /api/connectors/connections/:connectionId/agent-allowances/:agentId',
      'GET /api/connectors/connections/:connectionId/agent-allowances/:agentId/teams',
      'GET /api/connectors/connections/:connectionId',
      // Agents' requests, the preview, Undo and an app's actions (`owner-request-capabilities.ts`).
      'GET /api/connectors/agent-requests',
      'GET /api/connectors/agent-requests/:requestId',
      'POST /api/connectors/reconciliation/previews',
      'POST /api/connectors/access-changes/:changeId/reversal',
      'GET /api/connectors/apps/:toolkit/actions',
      // The state word on a pull request list (DOR-5458).
      'GET /api/connectors/pull-request-states',
      // The app catalog, and a program’s own reads (`program-door-capabilities.ts`).
      'GET /api/connectors/catalog',
      'GET /api/connectors/accessible',
      'GET /api/connectors/accessible/:connectionId/operations',
      'GET /api/connectors/accessible/subscriptions',
      'GET /api/connectors/usage/agent',
      'GET /api/connectors/program/reviews/:reviewRequestId',
    ].map((door) => [`${door} skips ALL /api/connectors/*`, covers(2, CONNECTOR_GATE_FOLDED_IN)])
  ),
  // A connection's notification doors (DOR-5520): each declares the connector-store precheck, and
  // the group's owner check for any other path is the account-decision bar.
  ...Object.fromEntries(
    [
      'GET /api/connectors/connections/:connectionId/events/definitions',
      'GET /api/connectors/connections/:connectionId/events/subscriptions',
      'POST /api/connectors/connections/:connectionId/events/subscriptions',
      'GET /api/connectors/connections/:connectionId/events/source',
      'PUT /api/connectors/connections/:connectionId/events/source',
      'DELETE /api/connectors/connections/:connectionId/events/subscriptions/:subscriptionId',
    ].flatMap((door) => [
      [`${door} skips ALL /api/connectors/*`, covers(2, CONNECTOR_GATE_FOLDED_IN)],
      [
        `${door} skips ALL /api/connectors/connections/:connectionId/events/*`,
        covers(1, NOTIFICATION_OWNER),
      ],
    ])
  ),
  // The gate in front of every connector group, folded in the same way.
  ...Object.fromEntries(
    [
      'GET /api/connectors/providers',
      'DELETE /api/connectors/providers/:provider/credential',
      'PUT /api/connectors/providers/:provider/credential',
    ].flatMap((door) => [
      [`${door} skips ALL /api/connectors/*`, covers(2, CONNECTOR_GATE_FOLDED_IN)],
    ])
  ),
  // The spaces switch on the space connections' routes, folded in as each capability's `spaceGate`.
  ...Object.fromEntries(
    [
      'GET /api/community-connections',
      'POST /api/community-connections',
      'GET /api/community-connections/:ref',
      'POST /api/community-connections/:ref/poll',
      'POST /api/community-connections/:ref/code',
      'DELETE /api/community-connections/:ref/pairing',
      'GET /api/community-connections/:ref/disconnect-impact',
      'DELETE /api/community-connections/:ref',
      'GET /api/community-connections/navigation',
      'PATCH /api/community-connections/navigation/order',
      'PUT /api/community-connections/navigation/installation',
      'PUT /api/community-connections/navigation/destination',
      'GET /api/community-connections/navigation/:ref/destination',
      // What the owner decided about one connected space.
      'GET /api/community-connections/:ref/wake-agents-from',
      'GET /api/community-connections/:ref/answer-in',
      'GET /api/community-connections/:ref/teammate-spend',
      'PUT /api/community-connections/:ref/wake-agents-from',
      'PUT /api/community-connections/:ref/answer-in',
      'PUT /api/community-connections/:ref/teammate-spend',
      'GET /api/community-connections/:ref/administer',
      'GET /api/community-connections/:ref/space/settings',
      'GET /api/community-connections/:ref/space/me',
      'GET /api/community-connections/:ref/space/members',
      'GET /api/community-connections/:ref/space/rules',
    ].map((door) => [
      `${door} skips ALL /api/community-connections/*`,
      covers(1, 'Its `spaceGate` answers `spaces_disabled` first while spaces are off.'),
    ])
  ),
  // The hosted-space gate and the no-store header are folded in (`cloud-read-capabilities.ts`).
  'GET /api/cloud/communities/name-check skips ALL /api/cloud/communities/*': covers(
    2,
    '`cloud.check_community_name` answers `spaces_disabled` while spaces are off, and `noStore`.'
  ),
  // The spaces switch on the remote spaces' routes, folded in as each capability's `spaceGate`.
  ...Object.fromEntries(
    [
      'GET /api/communities/:ref/agents',
      'POST /api/communities/:ref/agents/:localAgentId/enroll',
      'DELETE /api/communities/:ref/agents/:localAgentId',
      'POST /api/communities/:ref/rooms/:roomId/agents/:localAgentId/membership',
      'DELETE /api/communities/:ref/rooms/:roomId/agents/:localAgentId/membership',
      'GET /api/communities/:ref/dms',
      'POST /api/communities/:ref/dms',
      'PUT /api/communities/:ref/agents/:localAgentId/dms',
      'GET /api/communities/:ref/dms/:roomId/entries',
      'GET /api/communities/:ref/rooms/:roomId/standing',
      'PUT /api/communities/:ref/rules/acceptance',
      'PUT /api/communities/:ref/me/display-name',
      'POST /api/communities/:ref/rooms/:roomId/entries/:entryId/reports',
      'POST /api/communities/:ref/members/:memberId/reports',
      'GET /api/communities/:ref/rooms',
      'GET /api/communities/:ref/rooms/:roomId',
      'GET /api/communities/:ref/rooms/:roomId/entries',
      'POST /api/communities/:ref/rooms/:roomId/entries',
      'GET /api/communities/:ref/rooms/:roomId/members',
      'POST /api/communities/:ref/rooms/:roomId/membership',
      'DELETE /api/communities/:ref/rooms/:roomId/membership',
      'GET /api/communities/:ref/rooms/:roomId/read-cursor',
      'PUT /api/communities/:ref/rooms/:roomId/read-cursor',
      'POST /api/communities/:ref/rooms/:roomId/deliveries/:idempotencyKey/attempts',
      'POST /api/communities/:ref/rooms/:roomId/halt',
      'POST /api/communities/:ref/rooms/:roomId/agents/:localAgentId/halt',
    ].map((door) => [
      `${door} skips ALL /api/communities/*`,
      covers(1, 'Its `spaceGate` answers `spaces_disabled` first while spaces are off.'),
    ])
  ),
  // The hosted-space account doors and reads fold the same gate in as their `hosted-spaces` precheck.
  ...Object.fromEntries(
    [
      'POST /api/cloud/communities',
      'POST /api/cloud/communities/:communityId/claim-link',
      'POST /api/cloud/communities/:communityId/keep',
      'POST /api/cloud/communities/:communityId/restorations',
      'GET /api/cloud/communities',
      'GET /api/cloud/communities/moves/room',
      'GET /api/cloud/communities/moves/:moveId',
      'POST /api/cloud/communities/moves/:moveId/cancel',
    ].map((door) => [
      `${door} skips ALL /api/cloud/communities/*`,
      covers(
        2,
        'Its `hosted-spaces` precheck answers `spaces_disabled` first while spaces are off, and `noStore`.'
      ),
    ])
  ),
  // The sign-in addresses are read with an official space too, spaces off or not (DOR-4978).
  'GET /api/cloud/communities/sign-in-hosts skips ALL /api/cloud/communities/*': covers(
    2,
    'Its `official-space` precheck answers `spaces_disabled` first, as the gate did, and `noStore`.'
  ),
  // The group's middleware also checks where a change came from, never a read
  // (`auth/factors/owner-factors-capability.ts`).
  'GET /api/owner-factors skips ALL /api/owner-factors/*': covers(
    1,
    '`owner-factors.list` sends `no-store` itself (`noStore`), and the origin check is for changes.'
  ),
  'GET /api/tasks skips ALL /api/tasks': covers(1, TASK_STEP_UP_WRITES_ONLY),
  'GET /api/tasks skips ALL /api/tasks/*': covers(1, TASK_STEP_UP_WRITES_ONLY),
  'GET /api/tasks/runs skips ALL /api/tasks/*': covers(1, TASK_STEP_UP_WRITES_ONLY),
  'GET /api/tasks/runs/:id skips ALL /api/tasks/*': covers(1, TASK_STEP_UP_WRITES_ONLY),
  'GET /api/tasks/templates skips ALL /api/tasks/*': covers(1, TASK_STEP_UP_WRITES_ONLY),
  'GET /api/tasks/:id/connector-reads skips ALL /api/tasks/*': covers(1, TASK_STEP_UP_WRITES_ONLY),
  ...Object.fromEntries(
    [
      'POST /api/extensions/:id/dismiss-approval',
      'DELETE /api/extensions/:id/installation',
      'POST /api/extensions/:id/forget',
      'POST /api/extensions/:id/restart',
      'GET /api/extensions/:id/secrets',
      'GET /api/extensions/:id/settings',
      'GET /api/extensions/:id/decisions',
      'GET /api/extensions/:id/project-settings',
      'POST /api/extensions/:id/init-server',
      'PUT /api/extensions/:id/enabled',
      'DELETE /api/extensions/:id/enabled',
      'DELETE /api/extensions/:id/run-approval',
      'POST /api/extensions/:id/move-out',
      'GET /api/extensions/:id/data',
      'GET /api/extensions/:id/prefs',
      'PUT /api/extensions/:id/run-approval',
      'PUT /api/extensions/:id/project-settings',
      'PUT /api/extensions/:id/data',
      'PUT /api/extensions/:id/prefs',
      'POST /api/extensions/:id/media-tickets',
      'POST /api/extensions/:id/forward',
      'GET /api/extensions/:id/forward-agents',
      'PUT /api/extensions/:id/forward-agents',
      'GET /api/extensions/:id/rooms',
      'GET /api/extensions/:id/room-access',
      'PUT /api/extensions/:id/room-access',
      'POST /api/extensions/:id/start-work',
    ].map((door) => [
      `${door} skips ALL /api/extensions/media/:ticket`,
      covers(1, EXTENSION_ID_BEFORE_MEDIA),
    ])
  ),
  // The agent computer's doors (DOR-4978) fold the group's guard in: the `account-owner` bar in its
  // words, then the `clientId` request fact, the window check it ran next.
  ...Object.fromEntries(
    [
      'GET /api/computers',
      'GET /api/computers/frame',
      'POST /api/computers',
      'PUT /api/computers/running',
      'DELETE /api/computers/running',
      'POST /api/computers/sign-in-window',
      'POST /api/computers/sessions',
      'POST /api/computers/control',
      'DELETE /api/computers/control',
      'POST /api/computers/input',
    ].map((door) => [
      `${door} skips ALL /api/computers/*`,
      covers(
        1,
        'The capability runs the same owner bar, then the same window check, in the same words.'
      ),
    ])
  ),
  // The Agent browser's human controls on the mount (DOR-4978) declare the `local-browser` bar,
  // which runs the same function (`refuseLocalBrowserCaller`) the group's middleware runs.
  ...Object.fromEntries(
    LOCAL_BROWSER_MOUNT_DOORS.map((door) => [
      `${door} skips ALL /api/local-browser/*`,
      covers(1, 'Its `local-browser` bar runs the same check, `refuseLocalBrowserCaller`, first.'),
    ])
  ),
  // Restarting the server (`runtime-doors/server/server-restart-capability.ts`, DOR-4978).
  'POST /api/admin/restart skips ALL /api/admin/*': covers(
    1,
    'The capability declares the desktop-managed precheck, which answers the same 409 first.'
  ),
  // The page a sign-in ends on (DOR-4978): both doors declare the `place` bar.
  ...Object.fromEntries(
    ['GET /api/sign-in-landings/:id', 'POST /api/sign-in-landings/:id/retries'].map((door) => [
      `${door} skips ALL /api/sign-in-landings/*`,
      covers(
        1,
        'Its `place` bar runs the same check, `isAtThisComputer`, in the same words, first.'
      ),
    ])
  ),
  // Saving a chat folder, reading it back and starting a chat (`runtime-doors/session-locations/`).
  ...Object.fromEntries(
    [
      'POST /api/session-locations',
      'GET /api/session-locations/:id',
      'POST /api/session-locations/:id/chats',
      'POST /api/session-locations/chats',
    ].map((door) => [
      `${door} skips ALL /api/session-locations/*`,
      covers(
        1,
        'The capability asks the same first-Send bar before anything else (`callerFacts: personChat`).'
      ),
    ])
  ),
  // A canvas document's reads and page writes (DOR-5595): the document group's catch-all answers
  // only a path no route serves, and its body limit is the chain's own rule, run before the mount.
  ...Object.fromEntries(
    [
      'GET /api/canvas/docs/:id/channel',
      'GET /api/canvas/docs/:id/events/:eventId',
      'GET /api/canvas/docs/:id/routes',
      'GET /api/canvas/docs/:id/work',
      'GET /api/canvas/docs/:id/file-saves',
      'POST /api/canvas/docs/:id/events',
      'POST /api/canvas/docs/:id/file-saves/:eventId/recover',
      'PUT /api/canvas/docs/:id/routes/:routeId/grant',
    ].map((door) => [`${door} skips ALL /api/canvas/docs/*`, covers(1, CANVAS_DOCS_CATCH_ALL)])
  ),
  // Sending a report, and a person's own (DOR-4978): the feedback group's catch-all answers only a
  // path no route serves, and its body rule is the chain's own, which runs before the mount.
  ...Object.fromEntries(
    ['GET /api/feedback/mine', 'POST /api/feedback'].map((door) => [
      `${door} skips ALL /api/feedback/*`,
      covers(
        1,
        'The feedback catch-all answers only a path no route serves; its body rule runs in the chain, before the mount.'
      ),
    ])
  ),
});
