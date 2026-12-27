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
 * the mount (`caller-shape-held`, bar 7). More shapes stay for good: a cookie
 * of the route's own, the browser-viewer protocol, a proof in the body, a
 * `304` by ETag, an answer that is a secret, an answer built from the address
 * the caller used, and one path that runs several operations. Each entry says
 * which, and why.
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
   * Something only a person's own app window may do, which no agent call may
   * reach. Every capability can be called by its id, so it stays a hand route
   * for good: the first-run sharing card's report (ADR 261122-133041), and
   * looking for the browsers on this computer.
   */
  | 'person-window-only'
  /**
   * A route that sets or reads a cookie of its own as part of its answer: the hub's
   * browser-device cookie, the mini app access page's cookie, or the sign-in cookie read
   * to learn which sign-in asks. A capability's input and output carry no cookie, so these
   * stay for good (DOR-4978).
   */
  | 'cookie'
  /**
   * The app's browser-viewer protocol: this computer only, each call bound to a viewer's
   * nonce, behind its own on/off flags, with `nosniff` and `no-referrer` on every answer.
   * For good (DOR-4978).
   */
  | 'viewer-protocol'
  /**
   * A change that carries a proof in its body: the owner's password, a passkey answer
   * bound to the asking sign-in and its origin, an authenticator code, or a reset's
   * one-time token. A proof is never a capability input (Security t2d). For good.
   * Not `sign-in-handshake`: none of these sets a session cookie, and R15 pins that list.
   */
  | 'proof-in-body'
  /**
   * A read that answers `304` to a matching `If-None-Match`, by the ETag of what it reads.
   * The mount answers no `304`, so these stay for good (DOR-4978).
   */
  | 'conditional-read'
  /**
   * A route whose answer is a live secret: a token somebody can use as it is. Every
   * capability can be called by its id, from callers that print or keep what comes back,
   * so these answer on their own path only, never stored by a cache. For good (DOR-4978).
   */
  | 'secret-answer'
  /**
   * A route whose answer is a link on the address the caller used, read from the request's
   * scheme and `Host`. A capability never sees a header, so these stay hand routes until the
   * mount can hand one an address the server trusts. The architect's ruling (R10, DOR-4978).
   */
  | 'request-address'
  /**
   * One path that runs several operations, each with its own answers, picked by the body. A
   * capability is one operation. For good (DOR-4978).
   */
  | 'several-operations';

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

/** Why the hub's computer routes stay by hand: their guard mints the browser's device cookie. */
const HUB_DEVICE_COOKIE = "Sets the browser's device cookie when it has none.";

/** The same, for a call relayed to the computer, which names that browser by the cookie. */
const HUB_DEVICE_RELAYED = 'Names the asking browser by its device cookie, set here.';

/** Why the devices routes stay by hand: no-password installs read the sign-in cookie here. */
const SIGN_IN_COOKIE_READ = 'Reads the sign-in cookie to know which sign-in asks.';

/** Why the viewer's controls stay by hand. */
const VIEWER_CONTROL = "A person's control of a view, bound to its nonce.";

/** A route on one line: its method, its path and why. */
type RouteRow = readonly [HandRouteAllowlistEntry['method'], string, string];

/** A sign-in handshake step as an allowlist entry. */
const handshake = ([method, path, reason]: RouteRow): HandRouteAllowlistEntry => ({
  method,
  path,
  category: 'sign-in-handshake',
  reason,
});

/** Routes of one category, each on one line as its method, its path and why. */
const kept = (category: HandRouteCategory, rows: readonly RouteRow[]): HandRouteAllowlistEntry[] =>
  rows.map(([method, path, reason]) => ({ method, path, category, reason }));

/** A sign-in step the API document leaves out (Security, t2d). */
const keptOutHandshake = (step: RouteRow): HandRouteAllowlistEntry => ({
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

/** A page a browser renders, or a file it loads: never a callable API, so kept out. */
const htmlPage = (path: string, reason: string): HandRouteAllowlistEntry => ({
  method: 'GET',
  path,
  category: 'html-page',
  reason,
  keptOut: 'html-page',
});

export const HAND_ROUTE_ALLOWLIST: readonly HandRouteAllowlistEntry[] = [
  // A person's own window only: no capability, so no agent door (DOR-4999).
  {
    method: 'POST',
    path: '/api/sharing-card/shown',
    category: 'person-window-only',
    reason: "The first-run sharing card's render report; routes/telemetry-card.ts holds its bars.",
  },
  ...kept('person-window-only', [
    [
      'POST',
      '/api/your-browser/profile-scans',
      "Reads private browser details, on a person's tap only.",
    ],
  ]),
  // Streams: a response that stays open and sends events as they happen.
  stream('/api/events', 'The global event stream (SSE).'),
  stream(
    '/api/runs/:runId/events',
    "One run's status and reply, for the caller that started it (SSE, Last-Event-ID replay)."
  ),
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
  ...kept('bytes', [
    ['GET', '/api/files/raw', "A file's raw bytes."],
    ['GET', '/api/diff/baseline/raw', "A file's raw bytes at the diff's baseline."],
    ['POST', '/api/uploads', 'A multipart upload.'],
    ['GET', '/api/uploads/:filename', "An uploaded file's bytes."],
    ['GET', '/api/rooms/:id/files/raw', "A room file's raw bytes."],
    ['POST', '/api/rooms/:id/files', 'A multipart upload into a room folder.'],
    ['POST', '/api/rooms/:id/attachments', 'A multipart attachment upload.'],
    [
      'GET',
      '/api/rooms/:id/attachments/:attachmentId',
      "An attachment's bytes, never rendered on the app's origin.",
    ],
    ['GET', '/api/rooms/:id/canvas/media/:file', "A canvas media file's bytes."],
    ['GET', '/api/rooms/:id/history', 'A room export, streamed as a download.'],
    [
      'GET',
      '/api/communities/:ref/rooms/:roomId/attachments/:attachmentId',
      "A remote space attachment's bytes.",
    ],
    [
      'POST',
      '/api/communities/:ref/rooms/:roomId/attachments',
      'A multipart attachment upload to a remote space.',
    ],
    ['GET', '/api/sessions/:id/attachments/:file', "An image a chat's turn produced."],
    ['POST', '/api/sessions/:id/devtools/recording', 'A multipart browser recording upload.'],
    ['GET', '/api/profile/avatar/:id', "A profile photo's bytes."],
    ['POST', '/api/profile/avatar', 'A multipart profile photo upload.'],
    ['GET', '/api/connectors/catalog/logos/:serviceSlug', "A service logo's bytes."],
    ['PUT', '/api/cloud/communities/moves/:moveId/file', "A space move's export upload."],
    ['POST', '/api/cloud/communities/moves', 'Starts a space move, with its export as the body.'],
    ['GET', '/api/extensions/:id/bundle', "An app's compiled JavaScript."],
    [
      'POST',
      '/api/browser-viewers/:viewerId/files',
      'A multipart file handed to a viewed browser.',
    ],
    [
      'POST',
      '/api/browser-viewers/:viewerId/frame',
      "A viewed browser's next frame as JPEG bytes, or 204 when none is ready.",
    ],
    [
      'ALL',
      '/api/extensions/media/:ticket',
      "Video for an app's frame, by a one-time ticket (GET and HEAD).",
    ],
  ]),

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
  // A linked computer re-keying with its hub, signed by its pinned key, in the wire's own
  // shape (`@dorkos/shared/wire/rekey`); open on a hub only, documented in the API.
  ...(['/api/hub/relay-challenges', '/api/hub/relay-secrets'] as const).map((path) => ({
    method: 'POST' as const,
    path,
    category: 'callback' as const,
    reason: "A linked computer's signed re-key with its hub.",
  })),
  // The same computer's first link: its owner's code is its credential, never a sign-in.
  ...kept('callback', [
    ['POST', '/api/hub/link', 'A computer redeeming its link code, signed, in the wire shape.'],
  ]),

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
      ['GET', '/api/step-up/:heldActionId', "What one held action asks, for the confirm's sheet."],
    ] satisfies RouteRow[]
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
    ] satisfies RouteRow[]
  ).map(keptOutHandshake),

  // HTML pages and the files they load.
  htmlPage('/api/connectors/mini-app-access/page', "The mini app access page's HTML."),
  htmlPage('/api/connectors/mini-app-access/page.css', "The mini app access page's stylesheet."),
  htmlPage('/api/connectors/mini-app-access/page.js', "The mini app access page's script."),
  htmlPage('/api/extension-frame', "The empty, sandboxed document an app's screens run in."),
  htmlPage('/api/workbench/serve/:token', 'A served workbench page.'),
  htmlPage('/api/workbench/serve/:token/:splat{.+}', "A served workbench page's files."),
  htmlPage('/api/page-views/:token', "A fresh copy of the owner's own published page."),
  htmlPage('/api/page-views/:token/:splat{.+}', "The files of the owner's own page copy."),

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

  // A cookie of the route's own, set or read as part of its answer (DOR-4978).
  ...kept('cookie', [
    ['GET', '/api/hub/computers', HUB_DEVICE_COOKIE],
    ['GET', '/api/hub/computers/:computerId/agents/:agentId/chats', HUB_DEVICE_RELAYED],
    ['POST', '/api/hub/computers/:computerId/sessions/:sessionId/messages', HUB_DEVICE_RELAYED],
    ['POST', '/api/hub/computers/:computerId/sessions/:sessionId/interrupt', HUB_DEVICE_RELAYED],
    ['POST', '/api/hub/computers/:computerId/sessions/:sessionId/answers', HUB_DEVICE_RELAYED],
    ['POST', '/api/hub/computers/link-code', HUB_DEVICE_COOKIE],
    ['DELETE', '/api/hub/computers/:computerId', HUB_DEVICE_COOKIE],
    ['POST', '/api/connectors/mini-app-access/decision', "Needs the access page's own cookie."],
    ['GET', '/api/devices/sessions', SIGN_IN_COOKIE_READ],
    ['DELETE', '/api/devices/sessions/:id', SIGN_IN_COOKIE_READ],
    ['DELETE', '/api/devices/sessions', SIGN_IN_COOKIE_READ],
    ['GET', '/api/devices/sign-in-requests', SIGN_IN_COOKIE_READ],
  ]),
  // The browser-viewer protocol (DOR-4978): nonce-bound, this computer only, its own flags.
  ...kept('viewer-protocol', [
    ['POST', '/api/browser-viewers', 'Opens a view; answers its id and nonce.'],
    ['DELETE', '/api/browser-viewers/:viewerId', 'Closes a view by its nonce.'],
    ['POST', '/api/browser-viewers/:viewerId/take-over', VIEWER_CONTROL],
    ['POST', '/api/browser-viewers/:viewerId/input', VIEWER_CONTROL],
    ['POST', '/api/browser-viewers/:viewerId/hand-back', VIEWER_CONTROL],
    ['POST', '/api/browser-viewers/:viewerId/copies', VIEWER_CONTROL],
    ['POST', '/api/browser-viewers/:viewerId/paste', VIEWER_CONTROL],
    ['GET', '/api/local-browser/state', "The browser's state, for a view named by its nonce."],
  ]),
  // A proof in the body: never a capability input (Security t2d; DOR-4978).
  ...kept('proof-in-body', [
    ['POST', '/api/owner-factors/passkeys', "A new passkey's answer, for the asking sign-in."],
    ['POST', '/api/owner-factors/authenticator-setups', 'A passkey proof, then a new secret.'],
    ['POST', '/api/owner-factors/authenticators', 'An authenticator code confirms its setup.'],
    ['DELETE', '/api/owner-factors/:id', 'A passkey proof removes a sign-in check.'],
    ['DELETE', '/api/session-relay/passkeys', "The owner's password, in the body."],
    ['DELETE', '/api/session-relay/passkeys/:credentialId', "The owner's password, in the body."],
    ['PUT', '/api/devices/sessions/:id/runs-agents', 'A passkey proof, to turn it on.'],
    ['POST', '/api/devices/sign-in-requests/:id/decision', 'A passkey proof, to approve.'],
    ['POST', '/api/admin/resets', "A reset's one-time token, in the body."],
  ]),
  // A 304 by ETag, which the mount never answers (DOR-4978).
  ...kept('conditional-read', [
    [
      'GET',
      '/api/sessions/:id/messages',
      "A chat's history; 304 while the transcript's ETag holds.",
    ],
    ['GET', '/api/sessions/:id/tasks', "A chat's tasks; 304 while the transcript's ETag holds."],
  ]),

  // The answer is a secret: its own path only, never by id (DOR-4978).
  ...kept('secret-answer', [
    ['POST', '/api/admin/reset-tokens', 'Answers with the one-time token a reset takes.'],
    ['POST', '/api/config/mcp/reveal-token', 'Answers with the local MCP token.'],
    ['POST', '/api/config/mcp/rotate-token', 'Answers with the new local MCP token.'],
  ]),
  // The answer is a link on the address the caller used (R10, DOR-4978).
  ...kept('request-address', [
    ['POST', '/api/workbench/sign', 'Signed links on the address the caller reached.'],
    [
      'POST',
      '/api/runtimes/opencode/openrouter/oauth-flows',
      "A sign-in link whose way back is the caller's own address.",
    ],
  ]),
  // One path, several operations.
  ...kept('several-operations', [
    [
      'POST',
      '/api/agents',
      'Installs a package, creates from a template, or creates a plain agent (`agents.create_agent`).',
    ],
  ]),

  // The generic door every capability already runs through, and the two that pick a
  // connected app's capability by the action's own class and invoke it.
  ...kept('invoke', [
    ['POST', '/api/connectors/executions', "Runs a connected app's action, for a program."],
    ['POST', '/api/connectors/cli/executions', "The same, for the command line's own calls."],
  ]),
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
  // The moved notice: leaving changes no mark; marking again is a raise the route refuses.
  networkReachable('POST', '/api/permissions/owner-made/moved'),
  // The Outside text switch (fewer-asks §7.1): reachable to tighten only (network-raise-guard).
  networkReachable('PUT', '/api/permissions/outside-text'),
  networkReachable('PUT', '/api/agents/:agentId/permissions/outside-text'),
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
