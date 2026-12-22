/**
 * The hand routes that stay hand routes (ADR 261123-170830).
 *
 * Every other `/api` route is moving onto a capability `http` surface, which
 * the generic mount serves (`routes/capability-http.ts`). A route belongs here
 * only when its shape is one a capability cannot express: a stream, raw bytes
 * in or out, a callback another site calls, a sign-in handshake that sets a
 * cookie, an HTML page, the health and docs routes, or the invoke endpoint
 * every capability already runs through. One more holds writes the app makes
 * from the network on purpose until the mount can tell an API key from a person
 * (`network-reachable`, DOR-5267), and three confirm-first connector writes
 * wait until the mount can hand a confirm what was bound at the ask
 * (`confirm-binds-at-ask`, DOR-5540). Three approval answers stay until
 * DOR-5542 rules their person bar (`person-bar-differs`). Four routes keep
 * caller checks of a shape no other route has, which the architect held off
 * the mount (`caller-shape-held`, bar 7). Each entry says which, and why.
 *
 * `../__tests__/hand-route-census.test.ts` holds the line: every served `/api`
 * route is a mounted capability, on this list, or on the pending list
 * (`pending.json` beside it), which may only shrink. `scripts/api-lint` reads
 * this file too, so its `hand-registered-path` rule skips these routes.
 *
 * An entry with `keptOut` is also a route the API document leaves out on
 * purpose: api-lint's `undocumented-route` rule skips it, and fails when it is
 * documented after all or no longer served. That is all `keptOut` does. Only
 * api-lint reads it, never the session gate, a gate exemption, a rate limit or
 * which tools an agent sees (Security's condition, DOR-4978;
 * `../__tests__/kept-out-census.test.ts` holds it).
 *
 * This file imports nothing, so a script can load it with plain Node.
 *
 * @module http/hand-routes/allowlist
 */

/** Why a route stays a hand route. */
type HandRouteCategory =
  | 'stream'
  | 'bytes'
  | 'callback'
  | 'sign-in-handshake'
  | 'html-page'
  | 'health-docs'
  | 'invoke'
  /**
   * A write reachable from the network by design, held by hand until the mount can
   * tell an API key from a person (A5, DOR-5267). Security's ruling, 2026-11-25.
   */
  | 'network-reachable'
  /**
   * A confirm-first write whose confirm must run values the hand route worked
   * out at the ask (a connection's way back into the app). NOT a hand route for
   * good: the mount can't yet hand a confirm the values bound at the ask, so
   * these wait for DOR-5540 and leave this list when it lands. The architect's
   * ruling, 2026-12-01.
   */
  | 'confirm-binds-at-ask'
  /**
   * A person-only approval answer that stays a hand route until DOR-5542 rules
   * its person bar. NOT a hand route for good: these leave this list when it
   * lands. The architect's ruling.
   */
  | 'person-bar-differs'
  /**
   * A route whose caller checks have a shape of their own, which the mount's
   * caller bar (bar 7) would have to learn for this one route alone. The
   * architect held bar 7 (DOR-4978, 2026-12-12): each stays a hand route, its
   * reason naming its shape, and moves when a second route shares that shape.
   */
  | 'caller-shape-held'
  /**
   * A record only a person's own app window may write, which no agent call may
   * reach. Every capability can be called by its id, so it stays a hand route
   * for good: the first-run sharing card's report (ADR 261122-133041).
   */
  | 'person-window-only';

/**
 * The categories a route the API document leaves out may have, each with one
 * meaning there: a page a browser renders, a callback in another side's shape,
 * the document itself, or a sign-in step that is not a callable API.
 */
export const KEPT_OUT_CATEGORIES = [
  'html-page',
  'callback',
  'health-docs',
  'sign-in-handshake',
] as const;

/** One of {@link KEPT_OUT_CATEGORIES}. */
type KeptOutCategory = (typeof KEPT_OUT_CATEGORIES)[number];

/** One route that stays a hand route. */
export interface HandRouteAllowlistEntry {
  /** The method, upper-cased as the route census writes it (`ALL` for any). */
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'ALL';
  /** The path as Hono registers it and the route census writes it (`:param`). */
  readonly path: string;
  /** Which shape a capability cannot express. */
  readonly category: HandRouteCategory;
  /** One line on why. */
  readonly reason: string;
  /**
   * Set only when the API document leaves the route out on purpose, to its
   * `category` again; `reason` says why, once. Only api-lint reads it.
   */
  readonly keptOut?: KeptOutCategory;
}

/** Why the network-reachable writes stay by hand (Security's ruling on DOR-4978). */
const NETWORK_REACHABLE_HELD =
  'network-reachable by design, waits for A5 (API-key audience), DOR-5267';

/** Why the confirm-first connector writes stay by hand for now (the architect's ruling). */
const CONFIRM_BINDS_AT_ASK =
  'The confirm must run what the ask bound, which the mount cannot hand it yet, DOR-5540';

/** Why the approval answers stay by hand for now (the architect's ruling). */
const PERSON_BAR_DIFFERS = 'Stays a hand route until DOR-5542 rules its person bar';

/** A write reachable from the network by design, held until A5 (DOR-5267). */
const networkReachable = (
  method: HandRouteAllowlistEntry['method'],
  path: string
): HandRouteAllowlistEntry => ({
  method,
  path,
  category: 'network-reachable',
  reason: NETWORK_REACHABLE_HELD,
});

/** Why a route with a caller shape of its own stays by hand (the architect's ruling). */
const BAR_7_HELD =
  'mount caller bar 7 held (architect, Dec 12); moves when a second route shares this shape.';

/** A route held by its own caller shape, with the shape it has. */
const callerShape = (
  method: HandRouteAllowlistEntry['method'],
  path: string,
  shape: string
): HandRouteAllowlistEntry => ({
  method,
  path,
  category: 'caller-shape-held',
  reason: `${shape}; ${BAR_7_HELD}`,
});

/** A sign-in handshake step on one line: its method, its path and why. */
type Handshake = readonly [HandRouteAllowlistEntry['method'], string, string];

/** A sign-in handshake step as an allowlist entry. */
const handshake = ([method, path, reason]: Handshake): HandRouteAllowlistEntry => ({
  method,
  path,
  category: 'sign-in-handshake',
  reason,
});

/** A sign-in step the API document leaves out (Security, t2d). */
const keptOutHandshake = (step: Handshake): HandRouteAllowlistEntry => ({
  ...handshake(step),
  keptOut: 'sign-in-handshake',
});

/** Every route that stays a hand route, grouped by category. */
/**
 * Why the capability catalog stays here (A1 ruling R14): on the mount, a caller
 * whose space shows them nothing gets a 403, where this route answers the empty list.
 */
const CATALOG_MEMBER_VIEW =
  'The live list of what can be called; its member view differs on the mount';

/** A `GET` event stream (SSE), with its reason. */
const stream = (path: string, reason: string): HandRouteAllowlistEntry => ({
  method: 'GET',
  path,
  category: 'stream',
  reason,
});

/** A `GET` health or docs route, with its reason. */
const healthDocs = (path: string, reason: string): HandRouteAllowlistEntry => ({
  method: 'GET',
  path,
  category: 'health-docs',
  reason,
});

export const HAND_ROUTE_ALLOWLIST: readonly HandRouteAllowlistEntry[] = [
  // A person's own window only: no capability, so no agent door (DOR-4999).
  {
    method: 'POST',
    path: '/api/sharing-card/shown',
    category: 'person-window-only',
    reason: "The first-run sharing card's render report; routes/telemetry-card.ts holds its bars.",
  },
  // Streams: a response that stays open and sends events as they happen.
  stream('/api/events', 'The global event stream (SSE).'),
  stream('/api/sessions/:id/events', "A chat's durable event stream (SSE, Last-Event-ID replay)."),
  stream('/api/rooms/:id/events', "A room's live event stream (SSE)."),
  stream(
    '/api/communities/:ref/rooms/:roomId/events',
    "A remote space room's live event stream (SSE)."
  ),
  stream(
    '/api/extensions/:id/rooms/:roomId/threads/:entryId/events',
    "An app's thread event stream (SSE)."
  ),
  stream(
    '/api/hub/computers/:computerId/sessions/:sessionId/events',
    "A linked computer's chat stream, relayed by the hub (SSE)."
  ),
  {
    method: 'POST',
    path: '/api/discovery/scans',
    category: 'stream',
    reason: 'A folder scan that streams what it finds (SSE).',
  },
  {
    method: 'POST',
    path: '/api/runtimes/claude-code/provision',
    category: 'stream',
    reason: 'An install that streams its progress (SSE).',
  },
  {
    method: 'POST',
    path: '/api/runtimes/codex/provision',
    category: 'stream',
    reason: 'An install that streams its progress (SSE).',
  },
  {
    method: 'POST',
    path: '/api/runtimes/opencode/provision',
    category: 'stream',
    reason: 'An install that streams its progress (SSE).',
  },
  {
    method: 'POST',
    path: '/api/runtimes/opencode/ollama/provision',
    category: 'stream',
    reason: 'An install that streams its progress (SSE).',
  },
  {
    method: 'POST',
    path: '/api/runtimes/opencode/ollama/pull',
    category: 'stream',
    reason: 'A model download that streams its progress (SSE).',
  },

  // Bytes: a file's raw bytes out, or a multipart upload in.
  { method: 'GET', path: '/api/files/raw', category: 'bytes', reason: "A file's raw bytes." },
  {
    method: 'GET',
    path: '/api/diff/baseline/raw',
    category: 'bytes',
    reason: "A file's raw bytes at the diff's baseline.",
  },
  { method: 'POST', path: '/api/uploads', category: 'bytes', reason: 'A multipart upload.' },
  {
    method: 'GET',
    path: '/api/uploads/:filename',
    category: 'bytes',
    reason: "An uploaded file's bytes.",
  },
  {
    method: 'GET',
    path: '/api/rooms/:id/files/raw',
    category: 'bytes',
    reason: "A room file's raw bytes.",
  },
  {
    method: 'POST',
    path: '/api/rooms/:id/files',
    category: 'bytes',
    reason: 'A multipart upload into a room folder.',
  },
  {
    method: 'POST',
    path: '/api/rooms/:id/attachments',
    category: 'bytes',
    reason: 'A multipart attachment upload.',
  },
  {
    method: 'GET',
    path: '/api/rooms/:id/attachments/:attachmentId',
    category: 'bytes',
    reason: "An attachment's bytes, never rendered on the app's origin.",
  },
  {
    method: 'GET',
    path: '/api/rooms/:id/canvas/media/:file',
    category: 'bytes',
    reason: "A canvas media file's bytes.",
  },
  {
    method: 'GET',
    path: '/api/rooms/:id/history',
    category: 'bytes',
    reason: 'A room export, streamed as a download.',
  },
  {
    method: 'GET',
    path: '/api/communities/:ref/rooms/:roomId/attachments/:attachmentId',
    category: 'bytes',
    reason: "A remote space attachment's bytes.",
  },
  {
    method: 'POST',
    path: '/api/communities/:ref/rooms/:roomId/attachments',
    category: 'bytes',
    reason: 'A multipart attachment upload to a remote space.',
  },
  {
    method: 'GET',
    path: '/api/sessions/:id/attachments/:file',
    category: 'bytes',
    reason: "An image a chat's turn produced.",
  },
  {
    method: 'POST',
    path: '/api/sessions/:id/devtools/recording',
    category: 'bytes',
    reason: 'A multipart browser recording upload.',
  },
  {
    method: 'GET',
    path: '/api/profile/avatar/:id',
    category: 'bytes',
    reason: "A profile photo's bytes.",
  },
  {
    method: 'POST',
    path: '/api/profile/avatar',
    category: 'bytes',
    reason: 'A multipart profile photo upload.',
  },
  {
    method: 'GET',
    path: '/api/connectors/catalog/logos/:serviceSlug',
    category: 'bytes',
    reason: "A service logo's bytes.",
  },
  {
    method: 'PUT',
    path: '/api/cloud/communities/moves/:moveId/file',
    category: 'bytes',
    reason: "A space move's export upload.",
  },
  {
    method: 'POST',
    path: '/api/browser-viewers/:viewerId/files',
    category: 'bytes',
    reason: 'A multipart file handed to a viewed browser.',
  },
  {
    method: 'POST',
    path: '/api/browser-viewers/:viewerId/frame',
    category: 'bytes',
    reason: "A viewed browser's next frame as JPEG bytes, or 204 when none is ready.",
  },
  {
    method: 'ALL',
    path: '/api/extensions/media/:ticket',
    category: 'bytes',
    reason: "Video for an app's frame, by a one-time ticket (GET and HEAD).",
  },

  // Callbacks: another site or service calls these, in its own shape.
  {
    method: 'GET',
    path: '/api/agents/mcp-oauth/callback',
    category: 'callback',
    reason: "An MCP server's OAuth redirect.",
    keptOut: 'callback',
  },
  {
    method: 'GET',
    path: '/api/runtimes/opencode/openrouter/oauth/callback',
    category: 'callback',
    reason: "OpenRouter's OAuth redirect.",
    keptOut: 'callback',
  },
  {
    method: 'POST',
    path: '/api/connectors/webhooks/:providerInstanceId',
    category: 'callback',
    reason: "A connected service's signed webhook.",
    keptOut: 'callback',
  },
  {
    method: 'POST',
    path: '/api/relay/webhooks/:adapterId',
    category: 'callback',
    reason: "A chat connection's webhook.",
    keptOut: 'callback',
  },
  // A linked computer re-keying with its hub, signed by its pinned key, in the wire's own
  // shape (`@dorkos/shared/wire/rekey`); open on a hub only, documented in the API.
  ...(['/api/hub/relay-challenges', '/api/hub/relay-secrets'] as const).map((path) => ({
    method: 'POST' as const,
    path,
    category: 'callback' as const,
    reason: "A linked computer's signed re-key with its hub.",
  })),

  // Sign-in handshakes: steps that end by setting a session cookie. Security's ruling R15
  // (DOR-4978) added the owner's passkey challenge and resuming chat from the web. The
  // "Confirm it's you" steps before one held action stay hand routes too (Security t2d):
  // a password is never a capability input.
  ...(
    [
      ['ALL', '/api/auth/*', 'The sign-in library mounts its own routes and cookies.'],
      ['POST', '/api/session-relay/passkeys/options', "An approvals passkey's challenge."],
      [
        'POST',
        '/api/session-relay/passkeys/registrations',
        'Its answer, with no session by design.',
      ],
      ['POST', '/api/owner-factors/passkeys/options', "The owner's passkey challenge (R15)."],
      ['POST', '/api/session-relay/resume', "Held for the owner's password (R15)."],
      ['POST', '/api/person-session', "The owner's password step-up; sets its cookie."],
      ['POST', '/api/step-up/:heldActionId/password', 'Confirms one held action; a password.'],
      ['POST', '/api/step-up/:heldActionId/change-password', 'A new password, while confirming.'],
      ['DELETE', '/api/step-up/:heldActionId', 'Drops one held action.'],
    ] satisfies Handshake[]
  ).map(handshake),
  // Sign-in steps the API document leaves out (Security, t2d): the five that run before
  // any session exists, and the token that names which app a frame's call comes from.
  ...(
    [
      ['POST', '/api/desktop/sign-in', "The desktop app's sign-in, which sets the cookie."],
      [
        'POST',
        '/api/network-sign-in/start',
        'Signing in from your network, before the session gate.',
      ],
      ['POST', '/api/network-sign-in/finish', 'Sets the cookie of a sign-in from your network.'],
      [
        'POST',
        '/api/owner-sign-in/passkey/options',
        "The owner's passkey sign-in, before the gate.",
      ],
      ['POST', '/api/owner-sign-in/passkey/finish', "Sets the owner's passkey sign-in cookie."],
      [
        'POST',
        '/api/extension-frame/caller-token',
        "One frame's caller token, minted only for a person's window.",
      ],
    ] satisfies Handshake[]
  ).map(keptOutHandshake),

  // HTML pages and the files they load.
  {
    method: 'GET',
    path: '/api/connectors/mini-app-access/page',
    category: 'html-page',
    reason: "The mini app access page's HTML.",
    keptOut: 'html-page',
  },
  {
    method: 'GET',
    path: '/api/connectors/mini-app-access/page.css',
    category: 'html-page',
    reason: "The mini app access page's stylesheet.",
    keptOut: 'html-page',
  },
  {
    method: 'GET',
    path: '/api/connectors/mini-app-access/page.js',
    category: 'html-page',
    reason: "The mini app access page's script.",
    keptOut: 'html-page',
  },
  {
    method: 'GET',
    path: '/api/extension-frame',
    category: 'html-page',
    reason: "The empty, sandboxed document an app's screens run in.",
    keptOut: 'html-page',
  },
  {
    method: 'GET',
    path: '/api/workbench/serve/:token',
    category: 'html-page',
    reason: 'A served workbench page.',
    keptOut: 'html-page',
  },
  {
    method: 'GET',
    path: '/api/workbench/serve/:token/:splat{.+}',
    category: 'html-page',
    reason: "A served workbench page's files.",
    keptOut: 'html-page',
  },

  // Health and the API's own document.
  healthDocs('/api/health', 'The liveness check, answered before anything else is up.'),
  healthDocs('/api/health/deep', 'The deep health check.'),
  { ...healthDocs('/api/openapi.json', 'The OpenAPI document itself.'), keptOut: 'health-docs' },
  healthDocs('/api/capabilities/catalog', CATALOG_MEMBER_VIEW),
  { method: 'ALL', path: '/api/docs', category: 'health-docs', reason: 'The API reference page.' },
  {
    method: 'ALL',
    path: '/api/docs/*',
    category: 'health-docs',
    reason: "The API reference page's files.",
  },

  // Scheduled-task writes the app makes from the network on purpose (Security, DOR-5267).
  networkReachable('POST', '/api/tasks'),
  networkReachable('PATCH', '/api/tasks/:id'),
  networkReachable('DELETE', '/api/tasks/:id'),
  networkReachable('POST', '/api/tasks/:id/trigger'),
  networkReachable('PATCH', '/api/tasks/runs/:id'),
  networkReachable('POST', '/api/tasks/:id/approve-file'),
  networkReachable('POST', '/api/tasks/:id/connector-reads'),
  networkReachable('POST', '/api/tasks/:id/undo-agent-mode'),

  // Confirm-first connector writes, until a confirm can run what was asked (DOR-5540).
  {
    method: 'POST',
    path: '/api/connectors/connections',
    category: 'confirm-binds-at-ask',
    reason: CONFIRM_BINDS_AT_ASK,
  },
  {
    method: 'POST',
    path: '/api/connectors/connections/:connectionId/reconnect',
    category: 'confirm-binds-at-ask',
    reason: CONFIRM_BINDS_AT_ASK,
  },
  {
    method: 'POST',
    path: '/api/connectors/connections/:connectionId/resume',
    category: 'confirm-binds-at-ask',
    reason: CONFIRM_BINDS_AT_ASK,
  },
  {
    method: 'POST',
    path: '/api/connectors/reviews/:reviewRequestId/decision',
    category: 'confirm-binds-at-ask',
    reason: CONFIRM_BINDS_AT_ASK,
  },
  // Approval answers, until DOR-5542 rules their person bar.
  {
    method: 'POST',
    path: '/api/approvals/:id/ask-again',
    category: 'person-bar-differs',
    reason: PERSON_BAR_DIFFERS,
  },
  {
    method: 'POST',
    path: '/api/approvals/:id/decision',
    category: 'person-bar-differs',
    reason: PERSON_BAR_DIFFERS,
  },
  {
    method: 'POST',
    path: '/api/approvals/:id/dismiss-suggestion',
    category: 'person-bar-differs',
    reason: PERSON_BAR_DIFFERS,
  },
  // Three caller shapes the mount's caller bar would learn for one route each (DOR-4978).
  callerShape(
    'GET',
    '/api/projects/lookup',
    'Refuses a cross-site request, then the person bar, with no room-caller ladder, and records the root it looks up'
  ),
  callerShape(
    'POST',
    '/api/direct-chats',
    'The room-caller ladder, then the member gate, with no cross-site check or person bar, and the body read before the ladder'
  ),
  callerShape(
    'GET',
    '/api/direct-chats/by-session/:sessionId',
    'The room-caller ladder, then the member gate, with no cross-site check or person bar'
  ),
  callerShape(
    'GET',
    '/api/feedback/room-transcript',
    'Runs the room-caller ladder as a read and fails soft: a refusal answers 200 with empty text'
  ),

  // The generic door every capability already runs through.
  {
    method: 'POST',
    path: '/api/capabilities/:id/invoke',
    category: 'invoke',
    reason: 'Runs any capability by id, through the same dispatcher as its own path.',
  },

  // Reachable from your network on purpose. Security's ruling on DOR-4978: they
  // stay by hand until the API-key audience (A5) lands (DOR-5267).
  {
    method: 'PATCH',
    path: '/api/agents/:agentId/permissions',
    category: 'network-reachable',
    reason: 'network-reachable to lower only, network-raise-guard; waits for A5, DOR-5267',
  },
  // The owner's trusted sources (fewer-asks §7.2), held with the other permission writes.
  {
    method: 'POST',
    path: '/api/permissions/trusted-sources',
    category: 'network-reachable',
    reason: 'a raise, refused from the network (network-raise-guard); waits for A5, DOR-5267',
  },
  {
    method: 'DELETE',
    path: '/api/permissions/trusted-sources/:entryId',
    category: 'network-reachable',
    reason: 'network-reachable to remove only, which lowers; waits for A5, DOR-5267',
  },
  // Agents the owner made (fewer-asks §7.3): marking is a raise, refused by the route from the
  // network; unmarking lowers.
  {
    method: 'PUT',
    path: '/api/agents/:agentId/owner-made',
    category: 'network-reachable',
    reason:
      'network-reachable to unmark only, which lowers (network-raise-guard); waits for A5, DOR-5267',
  },
  {
    method: 'POST',
    path: '/api/permissions/owner-made/answer',
    category: 'network-reachable',
    reason:
      'a confirm is a raise, refused from the network (network-raise-guard); waits for A5, DOR-5267',
  },
  // The Outside text switch (fewer-asks §7.1), held with the other permission writes.
  {
    method: 'PUT',
    path: '/api/permissions/outside-text',
    category: 'network-reachable',
    reason: 'network-reachable to tighten only, network-raise-guard; waits for A5, DOR-5267',
  },
  {
    method: 'PUT',
    path: '/api/agents/:agentId/permissions/outside-text',
    category: 'network-reachable',
    reason: 'network-reachable to tighten only, network-raise-guard; waits for A5, DOR-5267',
  },
  networkReachable('POST', '/api/mesh/agents/:id/heartbeat'),
  networkReachable('POST', '/api/agents/lookups'),
  networkReachable('PATCH', '/api/agents/current'),
  // A person's review of a document's routes and unfinished work (Security, t1j): a replay
  // from a held device is refused in the route (`routes/canvas-doc-work-review.ts`).
  networkReachable('POST', '/api/canvas/docs/:id/routes/:routeId/review'),
  networkReachable('DELETE', '/api/canvas/docs/:id/routes/:routeId/grant'),
  networkReachable('POST', '/api/canvas/docs/:id/work/:batchId/replay'),
  networkReachable('PATCH', '/api/canvas/docs/:id/work/:batchId'),
];
