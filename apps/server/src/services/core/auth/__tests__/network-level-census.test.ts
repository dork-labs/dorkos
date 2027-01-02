/**
 * Every write route the server mounts, classified for the network level
 * (DOR-2969 part 3): either the network list refuses it, or it is named below as
 * allowed on the network, under a one-line reason. A new write route fails here
 * until somebody decides which.
 *
 * The inventory is the route census baseline (`http/__tests__/route-census.
 * baseline.json`), which `route-census.test.ts` holds equal to the routes the
 * real composed server serves, so a route cannot be added without landing here.
 */
import { describe, expect, it } from 'vitest';

import census from '../../../../http/__tests__/route-census.baseline.json' with { type: 'json' };
import { matchNetworkRefusedRoute } from '../sessions/network-level.js';

/**
 * Write routes a network sign-in keeps, by why. Each entry is a census line,
 * exactly as the baseline spells it.
 */
const ALLOWED_ON_NETWORK: Readonly<Record<string, readonly string[]>> = {
  // Security's PS5 ruling (item 3): a take-down only takes a page off the web, so a device the
  // owner let run agents keeps it; publishing a page, and the key, happen on the computer.
  'Published pages: taking a page down or stopping sharing it, which lets nobody new in': [
    'DELETE /api/pages/:pageId',
    'POST /api/pages/:pageId/unshare',
  ],
  'Chat: sending, steering and answering inside a chat, at the chat’s own level': [
    'POST /api/direct-chats',
    'POST /api/sessions/:sessionId/opened',
    'POST /api/sessions/:sessionId/stream-health',
    'POST /api/sessions/:sessionId/wait',
    'POST /api/sessions/:sessionId/fork',
    'DELETE /api/sessions/:sessionId/continue',
    // Moving a room agent to another account (re-seat): the room twin of
    // continuing a chat on another account, two lines up, so the same level.
    'POST /api/rooms/:id/members/:authorId/reseat',
    'POST /api/sessions/:sessionId/command-intents/:intent',
    'POST /api/sessions/:sessionId/process/switch',
    'POST /api/sessions/:sessionId/queue/:messageId/steer',
    'POST /api/sessions/:sessionId/reload-plugins',
    'POST /api/sessions/:sessionId/mcp-app/resource',
    'POST /api/sessions/:sessionId/devtools/action',
    'POST /api/sessions/:sessionId/devtools/ingest',
    'POST /api/sessions/:id/devtools/recording',
    'DELETE /api/sessions/:sessionId/queue/:messageId',
    'POST /api/sessions/:sessionId/canvas',
    'POST /api/sessions/:sessionId/canvas/:documentId/editing',
    'PATCH /api/sessions/:sessionId/canvas/:documentId',
    'DELETE /api/sessions/:sessionId/canvas/:documentId',
    'POST /api/uploads',
    'POST /api/canvas/docs/:id/events',
    'POST /api/session-locations',
    'POST /api/session-locations/:id/chats',
    'POST /api/session-locations/chats',
  ],
  'Rooms: talking in a room and running it, the same chat level': [
    'POST /api/rooms',
    'PATCH /api/rooms/:id',
    'POST /api/rooms/:id/entries/:entryId/reactions',
    'POST /api/rooms/:id/attachments',
    'POST /api/rooms/:id/members',
    'PATCH /api/rooms/:id/members/:authorId',
    'DELETE /api/rooms/:id/members/:authorId',
    'POST /api/rooms/:id/halt',
    'POST /api/rooms/:id/halt/:authorId',
    'POST /api/rooms/:id/holds/:authorId/promote',
    'PUT /api/rooms/:id/follow',
    'DELETE /api/rooms/:id/follow',
    'POST /api/rooms/:id/follow/view',
    'POST /api/rooms/:id/canvas',
    'POST /api/rooms/:id/canvas/viewing',
    'POST /api/rooms/:id/canvas/:documentId/editing',
    'POST /api/rooms/:id/canvas/:documentId/thread',
    'PATCH /api/rooms/:id/canvas/:documentId',
    'DELETE /api/rooms/:id/canvas/:documentId',
  ],
  'Communities: chat in a community this computer already belongs to': [
    'POST /api/communities/:ref/dms',
    'PUT /api/communities/:ref/agents/:localAgentId/dms',
    'POST /api/communities/:ref/agents/:localAgentId/enroll',
    'DELETE /api/communities/:ref/agents/:localAgentId',
    'PUT /api/communities/:ref/me/display-name',
    'PUT /api/communities/:ref/rules/acceptance',
    'POST /api/communities/:ref/rooms/:roomId/entries',
    'POST /api/communities/:ref/rooms/:roomId/entries/:entryId/reports',
    'POST /api/communities/:ref/members/:memberId/reports',
    'POST /api/communities/:ref/rooms/:roomId/attachments',
    'POST /api/communities/:ref/rooms/:roomId/deliveries/:idempotencyKey/attempts',
    'POST /api/communities/:ref/rooms/:roomId/halt',
    'POST /api/communities/:ref/rooms/:roomId/membership',
    'DELETE /api/communities/:ref/rooms/:roomId/membership',
    'POST /api/communities/:ref/rooms/:roomId/agents/:localAgentId/halt',
    'POST /api/communities/:ref/rooms/:roomId/agents/:localAgentId/membership',
    'DELETE /api/communities/:ref/rooms/:roomId/agents/:localAgentId/membership',
    'PUT /api/communities/:ref/rooms/:roomId/read-cursor',
    'POST /api/community-connections',
    'DELETE /api/community-connections/:ref',
    'DELETE /api/community-connections/:ref/pairing',
    'POST /api/community-connections/:ref/poll',
    'POST /api/community-connections/:ref/code',
    'PUT /api/community-connections/:ref/answer-in',
    'PUT /api/community-connections/:ref/wake-agents-from',
    'PATCH /api/community-connections/navigation/order',
    'PUT /api/community-connections/navigation/destination',
    'PUT /api/community-connections/navigation/installation',
    'POST /api/cloud/communities',
    'POST /api/cloud/communities/:communityId/claim-link',
    'POST /api/cloud/communities/:communityId/keep',
    'POST /api/cloud/communities/:communityId/restorations',
    'POST /api/cloud/communities/moves',
    'POST /api/cloud/communities/moves/:moveId/cancel',
    'PUT /api/cloud/communities/moves/:moveId/file',
  ],
  'Answers: approvals and agent questions; a destructive yes and act/destructive calls are refused in the route':
    [
      'POST /api/approvals/:id/decision',
      // Starts one person-only review; grants nothing and keeps the prior refusal.
      'POST /api/approvals/:id/ask-again',
      'POST /api/approvals/:id/dismiss-suggestion',
      // Every kind of answer, one door (DOR-4982); a yes and typed words are refused in the route.
      'POST /api/sessions/:sessionId/answers',
      'POST /api/capabilities/:id/invoke',
      'POST /api/connectors/reviews',
      'POST /api/connectors/reviews/:reviewRequestId/decision',
      'DELETE /api/connectors/holds/:holdId',
      'POST /api/extension-decisions/:id/action',
      'POST /api/extension-decisions/:id/offer',
      'POST /api/extensions/:id/decisions/:decisionId/action',
      'PUT /api/connectors/sessions/:sessionId/connections/:connectionId',
    ],
  // DOR-4999. Not a read-ish mark: with the switch CHANNEL_DEFAULTS_ACTIVE on,
  // this record decides whether an informed install starts sending.
  'The first-run sharing card: records that a person saw it, which gates sending once the per-build default is on; counts only with a signed-in session or the desktop app’s key':
    ['POST /api/sharing-card/shown'],
  'Read-ish marks: read cursors, dismissals, views and previews that change no power': [
    'PUT /api/read-cursors/:kind/:id',
    'PUT /api/extensions/:id/rooms/:roomId/threads/:entryId/read-cursor',
    'PATCH /api/notifications/:id',
    'PATCH /api/notifications',
    'POST /api/diff/baseline/advance',
    'POST /api/discovery/scans',
    'POST /api/agents/lookups',
    'POST /api/workspaces/ports',
    'POST /api/workspaces/:id/pin',
    'POST /api/workbench/port-checks',
    'POST /api/workbench/bridge',
    'POST /api/workbench/sign',
    // The owner's own view of a published page: mints a 30-minute read address into a fresh
    // copy, as `/api/workbench/sign` does; it publishes and shares nothing (canvas-html).
    'POST /api/pages/:pageId/view-token',
    'POST /api/marketplace/packages/:name/previews',
    'POST /api/marketplace/packages/:name/check-files',
    'POST /api/marketplace/held-back/:name/review',
    // A person skipping a security fix's notice: hides one card, grants nothing (DOR-3069).
    'POST /api/marketplace/update-notices/skip',
    'POST /api/marketplace/cache/prune',
    'DELETE /api/marketplace/cache',
    'POST /api/shapes/:name/fork',
    'POST /api/extensions/cwd-changed',
    'PUT /api/extensions/:id/data',
    // An app's screen data, bound to the app like /data (DOR-3293).
    'PUT /api/extensions/:id/prefs',
    // A frame's caller token: names which app is calling, grants nothing the
    // app's own routes, which the network keeps, do not (DOR-3293).
    'POST /api/extension-frame/caller-token',
    // A frame's video link: plays one path of the app's own routes, as no
    // person, which the network already reaches through api.media (DOR-4321).
    'POST /api/extensions/:id/media-tickets',
    'POST /api/cloud/credits/notices/dismiss',
    'DELETE /api/cloud/link-flows/current',
    'POST /api/cloud/account-link/checks',
    'POST /api/sign-in-landings/:id/retries',
    'POST /api/errors',
    'POST /api/feedback',
    'POST /api/relay/unclaimed-chats/:id/block',
    'POST /api/relay/unclaimed-chats/:id/ignore',
    'POST /api/relay/unclaimed-chats/:id/leave',
    'POST /api/mesh/agents/:id/heartbeat',
  ],
  'Your own things: profile, this device’s notifications, your own sign-out': [
    'PATCH /api/profile',
    'POST /api/profile/avatar',
    'DELETE /api/profile/avatar',
    'POST /api/profile/identities/:authorId',
    'DELETE /api/profile/identities/:authorId',
    'POST /api/push/subscriptions',
    'DELETE /api/push/subscriptions/:id',
    'DELETE /api/devices/sessions/:id',
  ],
  // DOR-3156/3172: the route reads whose handle it is and whether the socket is
  // encrypted, so the path alone cannot.
  'Handles: a person’s own anywhere; an agent’s refused by the route to a plain-http caller on the network':
    ['PATCH /api/rooms/authors/:authorId/handle'],
  // The generic capability mount (`routes/capability-http.ts`) runs the
  // capability dispatcher, which refuses every act and destructive capability
  // from the network before it runs, unless it declares a network mode (ADR
  // 261125-114705): pausing lowers power (`lowers-power`), and a person's own
  // to-do writes are held to the network hold (`person-held`, DOR-5070); so does
  // stopping a chat or one of its tasks (`lowers-power`, DOR-4978).
  'Capability paths: the dispatcher refuses act and destructive tiers; pausing and a person’s to-do and memory tidy writes declare a network mode':
    [
      'POST /api/agents/:agentId/pause',
      'POST /api/sessions/:sessionId/interrupt',
      'DELETE /api/sessions/:sessionId/tasks/:taskId',
      'POST /api/sessions/:sessionId/background-stops',
      // DOR-3563: a person or the asking agent stops a watch; `lowers-power`, it only takes power away.
      'DELETE /api/wakes/:registrationId',
      'POST /api/todos',
      'PATCH /api/todos/:id',
      'POST /api/todos/:id/runs',
      // A person's memory tidy writes (DOR-4308): `person-held`, as the to-do writes are.
      'POST /api/agents/:agentId/memory-tidy/runs',
      'POST /api/agents/:agentId/memory-tidy/restores',
      'POST /api/agents/:agentId/memory-tidy/mode',
      'PATCH /api/todo-promises/:id',
      'PUT /api/todo-promises/:id/confirmation',
      'POST /api/agents/:agentId/resume',
      // Clearing the mark on a HEARTBEAT.md: `act`, no network mode, so the dispatcher refuses the network.
      'POST /api/agents/:agentId/heartbeat/clear-mark',
      'POST /api/agents/:agentId/mcp-servers',
      'PATCH /api/agents/:agentId/mcp-servers/:name',
      'DELETE /api/agents/:agentId/mcp-servers/:name',
      'POST /api/agents/:agentId/mcp-servers/:name/import',
      'PUT /api/agents/:agentId/mcp-servers/:name/enabled',
      'DELETE /api/agents/:agentId/mcp-servers/:name/enabled',
      'POST /api/agents/:agentId/mcp-servers/:name/checks',
      'PUT /api/agents/:agentId/mcp-servers/:name/client',
      // A program's claims (DOR-5463): `act`, no network mode, so the dispatcher refuses the network.
      'POST /api/program-claims',
      'DELETE /api/program-claims',
      // Renaming a computer (W5): `act`, no network mode, so the dispatcher refuses the network.
      'PATCH /api/space-computers/:hostId',
      // Moving an agent to another computer (W18): `act`, no network mode, so refused.
      'PUT /api/agents/:agentId/placement',
      // Continuing a chat on another runtime (DOR-5552): `act`, no network mode, so refused.
      'POST /api/sessions/:sessionId/continue-on-runtime',
      // Where usage data goes (DOR-5000): `act`, no network mode, so refused, and
      // each door also takes the front-door bar itself.
      'POST /api/telemetry-destinations',
      'PATCH /api/telemetry-destinations/:id',
      'DELETE /api/telemetry-destinations/:id',
      'POST /api/telemetry-destinations/:id/test-events',
      'PUT /api/telemetry-destinations/built-in',
      // Forgetting this install (DOR-5010): the same bars as the destination doors.
      'POST /api/telemetry-forget',
      // The account link (DOR-5723): the same bars.
      'PUT /api/telemetry-account-link',
      // Clearing the turn usage history (DOR-5017): `act`, no network mode, so refused.
      'DELETE /api/runs/turn-usage',
      // Sending to an agent and stopping its run (DOR-5319): `act`, no network mode, so refused.
      'POST /api/messages',
      'POST /api/runs/:runId/halt',
    ],
  'Work and agents at the chat level: tasks, to-dos, agent settings': [
    'DELETE /api/tasks/:id',
    'PATCH /api/tasks/runs/:id',
    'PATCH /api/agents/current',
    'PUT /api/config/agents/defaultAgent',
  ],
  // `networkTurnHeld` (`sessions/network-turn-ceiling.ts`) decides which requests are held.
  'Starts a turn: the owner’s own sign-in runs it at the agent’s level (DOR-3242); anyone else from the network at the runtime’s default at most, Allow once only (DOR-3037)':
    [
      'POST /api/sessions/:sessionId/messages',
      'POST /api/sessions/:sessionId/continue',
      'POST /api/sessions/:sessionId/ui-action',
      'PATCH /api/sessions/:sessionId/queue/:messageId',
      'POST /api/rooms/:id/entries',
      'POST /api/rooms/:id/threads',
      // A mini app's reply as the person, in a room picked at the computer (DOR-3017).
      'POST /api/extensions/:id/rooms/:roomId/threads/:entryId/replies',
      // A comment the person typed in a mini app, forwarded as their own (DOR-3325).
      'POST /api/extensions/:id/forward',
      'POST /api/extensions/:id/start-work',
      'POST /api/relay/messages',
    ],
  'Lower only on the network: the route refuses a raise and allows a lower; Undo is refused (DOR-3037)':
    [
      'PATCH /api/sessions/:sessionId',
      'POST /api/tasks',
      'PATCH /api/tasks/:id',
      'POST /api/tasks/:id/trigger',
      // Putting back the mode an agent set: refused when the old mode is a raise (DOR-3703).
      'POST /api/tasks/:id/undo-agent-mode',
      // Approving a changed SKILL file lifts a cap, so it is an approval: refused (DOR-3703, M4).
      'POST /api/tasks/:id/approve-file',
      // Approving a schedule's connected-app reads is an approval: refused (DOR-4832).
      'POST /api/tasks/:id/connector-reads',
      'PATCH /api/permissions/defaults',
      'PUT /api/permissions/preset',
      'PATCH /api/agents/:agentId/permissions',
      'POST /api/permissions/history/:eventId/reversal',
      // Trusting a source is a raise, refused; removing one lowers (fewer-asks §7.2).
      'POST /api/permissions/trusted-sources',
      'DELETE /api/permissions/trusted-sources/:entryId',
      // Marking an agent as one you made is a raise, refused; unmarking lowers (fewer-asks §7.3).
      'PUT /api/agents/:agentId/owner-made',
      'POST /api/permissions/owner-made/answer',
      'POST /api/permissions/owner-made/moved',
      // A looser Outside text stop is a raise, refused; a stricter one lowers (fewer-asks §7.1).
      'PUT /api/permissions/outside-text',
      'PUT /api/agents/:agentId/permissions/outside-text',
    ],
  'Settings: front-door settings refused by the route; a looser Files & commands stop too (DOR-3037)':
    ['PATCH /api/config'],
  'The account: spending and billing, held to the owner bar; the key itself is refused': [
    'PUT /api/cloud/credits/default',
    'POST /api/cloud/credits/undo-filled',
    'PUT /api/heartbeats/triage-credits',
    'POST /api/cloud/billing/:page',
    'POST /api/cloud/account/exports',
    'POST /api/cloud/account/deletion',
    'POST /api/cloud/seats/:seatId/assign',
    'DELETE /api/cloud/seats/:seatId/assignment',
  ],
  'Settings: front-door settings in the body are refused by the route itself': [
    'PATCH /api/config',
  ],
  'Document routes: reviewing and turning off only narrow; allowing one is a standing route, so the route itself refuses the network':
    [
      'POST /api/canvas/docs/:id/routes/:routeId/review',
      'PUT /api/canvas/docs/:id/routes/:routeId/grant',
      'DELETE /api/canvas/docs/:id/routes/:routeId/grant',
    ],
  // DOR-4977, Security t2d 12-04: each only takes power away and can be undone from the
  // network. Disconnecting, renaming and removing an account, and every raise, stay refused.
  'Connections: the owner’s sign-in on a device let run agents may lower or keep; raises stay confirm-first':
    [
      'POST /api/connectors/connections/:connectionId/pause',
      'PUT /api/connectors/connections/:connectionId/exclusions/:agentId',
      'DELETE /api/connectors/connections/:connectionId/every-agent',
      'DELETE /api/connectors/connections/:connectionId/agent-allowances/:agentId',
      'DELETE /api/connectors/connections/:connectionId/events/subscriptions/:subscriptionId',
      'PUT /api/connectors/connections/:connectionId/writes-back',
    ],
  // DOR-4978: not a read-ish mark. It deletes records nobody can get back, so it is behind the
  // account-owner bar (`relay.remove_dead_letters`), which the owner's network sign-in passes.
  'Relay’s dead letters: removing a group, only the owner, behind the account-owner bar': [
    'DELETE /api/relay/dead-letters',
  ],
  'Mini app access: taking a yes back only narrows, and a person can approve it again': [
    'DELETE /api/connectors/mini-app-access/:approvalId',
  ],
  'Document work review: one run under a route that is already allowed, or clearing it, which only narrows':
    ['POST /api/canvas/docs/:id/work/:batchId/replay', 'PATCH /api/canvas/docs/:id/work/:batchId'],
  // DOR-3234: plain-http network gets `insecure-connection` from the route itself,
  // with no password field, so the password never crosses the network in the clear.
  '"Confirm it’s you": the route itself refuses a plain-http caller on the network': [
    'DELETE /api/step-up/:heldActionId',
    'POST /api/step-up/:heldActionId/change-password',
    'POST /api/step-up/:heldActionId/password',
  ],
  // DOR-4744: a network device asks for a code and types it, with no password.
  'Signing in on the network: a device by a code from this computer': [
    'POST /api/network-sign-in/start',
    'POST /api/network-sign-in/finish',
  ],
  // DOR-3647: answers 404 on the network itself, before any check.
  'Passkey sign-in: refused on the network by the route itself, before the gate': [
    'POST /api/owner-sign-in/passkey/options',
    'POST /api/owner-sign-in/passkey/finish',
  ],
  'Already this computer only: the route refuses every other caller': [
    'POST /api/browser-viewers',
    'POST /api/browser-viewers/:viewerId/frame',
    'POST /api/browser-viewers/:viewerId/take-over',
    'POST /api/browser-viewers/:viewerId/input',
    'POST /api/browser-viewers/:viewerId/hand-back',
    'POST /api/browser-viewers/:viewerId/copies',
    'POST /api/browser-viewers/:viewerId/paste',
    'POST /api/browser-viewers/:viewerId/files',
    'DELETE /api/browser-viewers/:viewerId',
    // A person's switches at this computer, behind the `this-computer` bar (DOR-4209, DOR-4978).
    'POST /api/system/shell-check/continue',
    'POST /api/system/load-gate/jobs/:jobId/let-through',
    'POST /api/system/load-gate/jobs/:jobId/urgent',
    'POST /api/system/load-gate/jobs/:jobId/front',
    'POST /api/desktop/sign-in',
    'POST /api/person-session',
    'POST /api/onboarding/first-run',
    'POST /api/onboarding/welcome',
    'POST /api/local-browser/windows',
    'POST /api/local-browser/navigate',
    'POST /api/local-browser/take-over',
    'POST /api/local-browser/history',
    'POST /api/local-browser/pause',
    'POST /api/local-browser/resume',
    'POST /api/local-browser/disconnect',
    'POST /api/local-browser/tabs/:id/select',
    'POST /api/local-browser/profiles',
    'DELETE /api/local-browser/profiles/:id',
    'POST /api/local-browser/profiles/:id/forget-sign-ins',
    'POST /api/local-browser/profiles/:id/agents',
    'DELETE /api/local-browser/profiles/:id/agents/:agentId',
    'POST /api/local-browser/sign-in-window',
    'DELETE /api/local-browser/sign-in-window',
    'POST /api/local-browser/handoff/hand-back',
    'DELETE /api/local-browser/handoff',
    // Settings → Backups: the route's own person bar refuses a plain-http caller on the network (DOR-4253).
    'DELETE /api/config/backups/:name',
    'PATCH /api/config/backups/:name',
  ],
  // Long served; the census first saw these when a test server began mounting
  // them (DOR-4978). Security to confirm the network level keeps them.
  'The local agent computer: owner-only in the route (a person, the install owner under login)': [
    'POST /api/computers',
    'PUT /api/computers/running',
    'DELETE /api/computers/running',
    'POST /api/computers/sign-in-window',
    'POST /api/computers/sessions',
    'POST /api/computers/control',
    'DELETE /api/computers/control',
    'POST /api/computers/input',
  ],
  'Inbound and signed: a provider’s webhook, never a person on the network': [
    'POST /api/connectors/webhooks/:providerInstanceId',
  ],
  'Hub only: a hub has no network route': [
    'POST /api/hub/link',
    'POST /api/hub/relay-challenges',
    'POST /api/hub/relay-secrets',
    'POST /api/hub/computers/link-code',
    'DELETE /api/hub/computers/:computerId',
    'POST /api/hub/computers/:computerId/sessions/:sessionId/messages',
    'POST /api/hub/computers/:computerId/sessions/:sessionId/interrupt',
    'POST /api/hub/computers/:computerId/sessions/:sessionId/answers',
  ],
};

/** The ready gate's reason: it only holds or refuses, and its routes are listed. */
const WAITS_FOR_MINI_APPS = 'Group middleware; only holds or refuses while mini apps load.';

/**
 * `ALL` lines: group middleware and whole-group handlers, not one write.
 * Their writes are listed one by one; the few handlers are named.
 */
const MOUNTS: Readonly<Record<string, string>> = {
  'ALL /api/browser-viewers/*': 'Group middleware; owner session on this computer only.',
  'ALL /api/admin/*': 'Group middleware; its writes are refused one by one.',
  'ALL /api/auth/*': 'Better Auth; its key, password and sign-out writes are refused by path.',
  'ALL /api/person-session/*': 'The owner’s step-up; its one write is listed.',
  'ALL /api/step-up/*': '"Confirm it’s you" before one action; its writes are listed.',
  'ALL /api/tasks': 'Asks the app for the step-up before a task change; the writes are listed.',
  'ALL /api/tasks/*': 'Asks the app for the step-up before a task change; the writes are listed.',
  'ALL /api/canvas/docs/*': 'Group middleware for shared documents.',
  'ALL /api/cloud/communities/*': 'Group middleware for hosted communities.',
  'ALL /api/communities/*': 'Group middleware for community rooms.',
  'ALL /api/community-connections/*': 'Group middleware for community membership.',
  'ALL /api/computers/*': 'Group middleware; the owner bar for the local agent computer.',
  'ALL /api/connectors/*': 'Group middleware; connected-app writes are refused by path.',
  'ALL /api/connectors/connections/:connectionId/events': 'An app’s event stream.',
  'ALL /api/connectors/connections/:connectionId/events/*': 'An app’s event stream.',
  'ALL /api/devices/*': 'Group middleware; signing out everywhere else is refused by path.',
  'ALL /api/owner-factors/*': 'Group middleware; its writes are refused by path.',
  'ALL /api/docs': 'The API reference, read only.',
  'ALL /api/docs/*': 'The API reference, read only.',
  'ALL /api/ext/:id': 'An extension’s own page; extensions are turned on at the computer.',
  'ALL /api/ext/:id/*': 'An extension’s own page; extensions are turned on at the computer.',
  'ALL /api/extensions/media/:ticket': 'A video link: plays only, as no person (DOR-4321).',
  // The mini apps' ready gate (`routes/extensions-ready-gate.ts`): it only holds a
  // request until the first mini-app scan is done, or refuses it with a 503. It grants
  // and writes nothing, runs after the network check, and each route behind it keeps
  // its own line in this census.
  'ALL /api/extensions': WAITS_FOR_MINI_APPS,
  'ALL /api/extensions/*': WAITS_FOR_MINI_APPS,
  'ALL /api/ext/*': WAITS_FOR_MINI_APPS,
  'ALL /api/extension-frame': WAITS_FOR_MINI_APPS,
  'ALL /api/extension-frame/*': WAITS_FOR_MINI_APPS,
  'ALL /api/extension-decisions': WAITS_FOR_MINI_APPS,
  'ALL /api/extension-decisions/*': WAITS_FOR_MINI_APPS,
  'ALL /api/connectors/mini-app-access': WAITS_FOR_MINI_APPS,
  'ALL /api/connectors/mini-app-access/*': WAITS_FOR_MINI_APPS,
  // `routes/marketplace-off.ts`: refuses every call with a 503 once the first mini-app
  // scan failed, and passes everything through until then. Grants and writes nothing.
  'ALL /api/marketplace': 'Group middleware; only refuses, once the mini apps failed to start.',
  'ALL /api/marketplace/*': 'Group middleware; only refuses, once the mini apps failed to start.',
  'ALL /api/feedback/*': 'Group middleware for feedback.',
  'ALL /api/hub/computers/*': 'Hub only: a hub has no network route.',
  'ALL /api/local-browser/*': 'Group middleware; every route is this computer only.',
  'ALL /api/runtime-control/starts/*': 'Prepared chat controls are refused on the network.',
  'ALL /api/session-locations/*': 'Group middleware for where chats live.',
  'ALL /api/sessions/:id/*': 'Group middleware for a chat.',
  'ALL /api/sign-in-landings/*': 'Group middleware for sign-in landing pages.',
  'ALL /api/test/mcp-oauth/mcp': 'Test runtime only.',
  'ALL /mcp': 'Agent tools; a cookie is refused there, a key decides.',
  'ALL /relay/computer': 'A Mac home’s dial path: 404 here, served only on its pipes (W6).',
  'ALL /relay/link': 'A Mac home’s link path: 404 here, served only on its pipes (W6).',
};

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** A census path with every parameter filled in, as a request would name it. */
function samplePath(path: string): string {
  return path.replace(/:[A-Za-z]+(?:\{[^}]*\})?/g, 'x');
}

const routes = census.routes as string[];
const allowed = new Map(
  Object.entries(ALLOWED_ON_NETWORK).flatMap(([reason, list]) =>
    list.map((route) => [route, reason] as const)
  )
);

describe('every write route is classified for the network level', () => {
  const writes = routes.filter((route) => WRITE_METHODS.has(route.split(' ')[0]!));
  // Test-only routes are mounted only under the test runtime.
  const product = writes.filter((route) => !route.includes(' /api/test/'));

  it.each(product)('%s', (route) => {
    const [method, path] = route.split(' ') as [string, string];
    const refused = matchNetworkRefusedRoute(method, [samplePath(path)], false) !== undefined;
    // Exactly one: refused by the list, or allowed with a reason. Never both.
    expect({ refused, allowed: allowed.has(route) }).toEqual(
      refused ? { refused: true, allowed: false } : { refused: false, allowed: true }
    );
  });

  it('classifies every group mount', () => {
    const mounts = routes.filter((route) => route.startsWith('ALL '));
    expect(mounts.filter((route) => MOUNTS[route] === undefined)).toEqual([]);
  });

  it('names no route the server no longer serves', () => {
    const served = new Set(routes);
    expect([...allowed.keys(), ...Object.keys(MOUNTS)].filter((r) => !served.has(r))).toEqual([]);
  });

  it('keeps the refused set from collapsing: most writes that matter stay refused', () => {
    const refused = product.filter((route) => {
      const [method, path] = route.split(' ') as [string, string];
      return matchNetworkRefusedRoute(method, [samplePath(path)], false) !== undefined;
    });
    expect(refused.length).toBeGreaterThan(60);
  });
});
