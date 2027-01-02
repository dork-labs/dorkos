/**
 * Groups of the agent-writes census's refused list (`agent-writes-census.test.ts`),
 * kept here so the census file stays under its line budget.
 *
 * @module services/core/agent-computer/__tests__/agent-writes-census.fixtures
 */

/** One refused group: why, and its routes. */
type RefusedGroup = readonly [reason: string, routes: readonly string[]];

/** The connections' writes. */
export const CONNECTIONS_REFUSED: RefusedGroup = [
  'connections are the hub’s',
  [
    'ALL /api/communities/*',
    'ALL /api/community-connections/*',
    'ALL /api/connectors/*',
    'ALL /api/connectors/connections/:connectionId/events',
    'ALL /api/connectors/connections/:connectionId/events/*',
    'DELETE /api/communities/:ref/agents/:localAgentId',
    'DELETE /api/communities/:ref/rooms/:roomId/agents/:localAgentId/membership',
    'DELETE /api/communities/:ref/rooms/:roomId/membership',
    'DELETE /api/community-connections/:ref',
    'DELETE /api/connectors/connections/:connectionId',
    'DELETE /api/connectors/connections/:connectionId/events/subscriptions/:subscriptionId',
    'DELETE /api/connectors/connections/:connectionId/every-agent',
    'DELETE /api/connectors/providers/:provider/credential',
    'DELETE /api/relay/adapters/:id',
    'DELETE /api/relay/adapters/:id/confirm-references',
    'DELETE /api/relay/bindings/:id',
    'DELETE /api/relay/dead-letters',
    'DELETE /api/relay/endpoints/:subject{.+}',
    'PATCH /api/connectors/connections/:connectionId',
    'PATCH /api/relay/adapters/:id/config',
    'PATCH /api/relay/bindings/:id',
    'POST /api/communities/:ref/agents/:localAgentId/enroll',
    'POST /api/communities/:ref/dms',
    'POST /api/communities/:ref/rooms/:roomId/agents/:localAgentId/halt',
    'POST /api/communities/:ref/rooms/:roomId/agents/:localAgentId/membership',
    'POST /api/communities/:ref/rooms/:roomId/attachments',
    'POST /api/communities/:ref/rooms/:roomId/deliveries/:idempotencyKey/attempts',
    'POST /api/communities/:ref/rooms/:roomId/entries',
    'POST /api/communities/:ref/rooms/:roomId/entries/:entryId/reports',
    'POST /api/communities/:ref/members/:memberId/reports',
    'POST /api/communities/:ref/rooms/:roomId/halt',
    'POST /api/communities/:ref/rooms/:roomId/membership',
    'POST /api/community-connections',
    'DELETE /api/community-connections/:ref/pairing',
    'POST /api/community-connections/:ref/poll',
    'POST /api/community-connections/:ref/code',
    'PATCH /api/community-connections/navigation/order',
    'POST /api/connectors/agent-requests/:requestId/authentication-flows',
    'POST /api/connectors/agent-requests/:requestId/decision',
    'POST /api/connectors/cli/executions',
    'POST /api/connectors/connections',
    'POST /api/connectors/connections/:connectionId/events/subscriptions',
    'POST /api/connectors/connections/:connectionId/pause',
    'POST /api/connectors/connections/:connectionId/reconnect',
    'DELETE /api/connectors/connections/:connectionId/listing',
    'POST /api/connectors/connections/:connectionId/resume',
    'POST /api/connectors/executions',
    'DELETE /api/connectors/holds/:holdId',
    'POST /api/connectors/reconciliation/revisions',
    'POST /api/connectors/reconciliation/previews',
    'POST /api/connectors/reviews',
    'POST /api/connectors/reviews/:reviewRequestId/decision',
    'DELETE /api/connectors/mini-app-access/:approvalId',
    'POST /api/connectors/mini-app-access/decision',
    'POST /api/connectors/webhooks/:providerInstanceId',
    'POST /api/relay/adapters',
    'POST /api/relay/adapters/:id/confirm-references',
    'DELETE /api/relay/adapters/:id/enabled',
    'PUT /api/relay/adapters/:id/enabled',
    'POST /api/relay/adapters/reloads',
    'POST /api/relay/adapters/config-tests',
    'POST /api/relay/bindings',
    'POST /api/relay/bindings/:id/tests',
    'POST /api/relay/bindings/widenings',
    'POST /api/relay/endpoints',
    'POST /api/relay/messages',
    'POST /api/relay/unclaimed-chats/:id/block',
    'POST /api/relay/unclaimed-chats/:id/binding',
    'POST /api/relay/unclaimed-chats/:id/ignore',
    'POST /api/relay/unclaimed-chats/:id/leave',
    'PUT /api/communities/:ref/agents/:localAgentId/dms',
    'PUT /api/communities/:ref/me/display-name',
    'PUT /api/communities/:ref/rooms/:roomId/read-cursor',
    'PUT /api/communities/:ref/rules/acceptance',
    'PUT /api/community-connections/:ref/answer-in',
    'PUT /api/community-connections/:ref/wake-agents-from',
    'PUT /api/community-connections/navigation/destination',
    'PUT /api/community-connections/navigation/installation',
    'PUT /api/connectors/connections/:connectionId/events/source',
    'PUT /api/connectors/providers/:provider/credential',
    'PUT /api/connectors/sessions/:sessionId/connections/:connectionId',
    // The monthly spend limit and app prices are the person's, set at the hub (DOR-4204).
    'PUT /api/connectors/spending/limit',
    'PUT /api/connectors/spending/prices/:toolkit',
    'PUT /api/community-connections/:ref/teammate-spend',
  ],
];

/** The file browser's writes, person-only capabilities since DOR-4978. */
export const FILE_BROWSER_REFUSED: RefusedGroup = [
  'the file browser’s writes are a person’s (files.*, person-only); agents use their own runtime’s file tools (DOR-4978)',
  ['DELETE /api/files', 'POST /api/files', 'POST /api/files/rename', 'PUT /api/files/content'],
];

/** A person's changes to a room's own files (`rooms.*_file`), on the hub since DOR-4978. */
export const ROOM_FILES_REFUSED: RefusedGroup = [
  'a room’s own copy of its files is a person’s to change; an agent has a working copy and merges',
  [
    'DELETE /api/rooms/:id/files',
    'PATCH /api/rooms/:id/files',
    'POST /api/rooms/:id/files/from-attachment',
    'PUT /api/rooms/:id/files/content',
  ],
];

/** A person's own API keys (DOR-5313): nobody signs in on an agent computer, so nobody manages one. */
export const PROGRAMS_REFUSED: RefusedGroup = [
  'a person’s own API keys; no person signs in here',
  ['POST /api/programs', 'PATCH /api/programs/:programId', 'DELETE /api/programs/:programId'],
];

/**
 * A program's claims on work (DOR-5463): only a program, by its own key, passes their bar, and an
 * agent computer admits its agents alone. Agents claim through their chats (`work_claim`, /mcp).
 */
export const PROGRAM_CLAIMS_REFUSED: RefusedGroup = [
  'a program’s claims on work, by its own key; an agent computer admits only its agents, which claim with work_claim',
  ['POST /api/program-claims', 'DELETE /api/program-claims'],
];

/**
 * The computer record (spec `space-computer-contract` §8, W5): a home keeps it, a person writes
 * it, and an agent computer is no home. Its agents never change where they run.
 */
export const SPACE_COMPUTERS_REFUSED: RefusedGroup = [
  'the computer record is the home’s, and a person’s to change; an agent computer is no home',
  // The second says where an agent runs (W18).
  ['PATCH /api/space-computers/:hostId', 'PUT /api/agents/:agentId/placement'],
];

/** A Mac home's two paths: 404 on every listener here, served only on its pipes' own (W6). */
export const MAC_HOME_PATHS_REFUSED: RefusedGroup = [
  'a Mac home’s two paths, refused with 404 here: served only on its pipes’ own listeners (W6)',
  ['ALL /relay/computer', 'ALL /relay/link'],
];

/**
 * The owner's local agent computer (`routes/computers.ts`): owner-only in the route, and an
 * agent never drives the desktop it is watched on. Long served; the census first saw it when a
 * test server began mounting the routes (DOR-4978).
 */
export const LOCAL_COMPUTER_REFUSED: RefusedGroup = [
  'the owner’s local agent computer: the owner’s own window drives it, never an agent',
  [
    'ALL /api/computers/*',
    'POST /api/computers',
    'PUT /api/computers/running',
    'DELETE /api/computers/running',
    'POST /api/computers/sign-in-window',
    'POST /api/computers/sessions',
    'POST /api/computers/control',
    'DELETE /api/computers/control',
    'POST /api/computers/input',
  ],
];

/** Prepared chat control is available only on a personal computer. */
const PREPARED_CHAT_CONTROLS_REFUSED: RefusedGroup = [
  'a prepared chat starts only on the personal computer that owns its lease',
  [
    'ALL /api/runtime-control/starts/*',
    'POST /api/runtime-control/starts',
    'POST /api/runtime-control/starts/:leaseId/cancellations',
    'POST /api/runtime-control/starts/:leaseId/releases',
    'POST /api/runtime-control/starts/:leaseId/status',
  ],
];

/** Where usage data goes (DOR-5000), and forgetting this install (DOR-5010). */
const TELEMETRY_DESTINATIONS_REFUSED: RefusedGroup = [
  'where usage data goes, and forgetting this install, are the owner’s, behind the person and front-door bars',
  [
    'DELETE /api/telemetry-destinations/:id',
    'PATCH /api/telemetry-destinations/:id',
    'POST /api/telemetry-destinations',
    'POST /api/telemetry-destinations/:id/test-events',
    'PUT /api/telemetry-destinations/built-in',
    'POST /api/telemetry-forget',
    'PUT /api/telemetry-account-link',
  ],
];

/** The turn usage ledger (DOR-5017): the home's record of what the space's turns used. */
const TURN_USAGE_REFUSED: RefusedGroup = [
  'the turn usage ledger is the home’s: an agent computer sends usage facts, never clears them',
  ['DELETE /api/runs/turn-usage'],
];

/** Sending to an agent directly and stopping its run (DOR-5319): the space side's, the home's. */
const DIRECT_SENDS_REFUSED: RefusedGroup = [
  'a direct send is accepted by the space side, which an agent computer is not; its agents use chat_send',
  ['POST /api/messages', 'POST /api/runs/:runId/halt'],
];

/** Published pages (DOR-4841, PS5): the home's, never an agent computer's. */
const PAGES_REFUSED: RefusedGroup = [
  'published pages are the home’s: it holds the DorkOS Publish key and the page records',
  [
    'POST /api/page-previews',
    'POST /api/pages',
    'POST /api/pages/:pageId/versions',
    'DELETE /api/pages/:pageId',
    'POST /api/pages/:pageId/password',
    'POST /api/pages/:pageId/shared-link',
    'POST /api/pages/:pageId/list-entries',
    'POST /api/pages/:pageId/new-password',
    'POST /api/pages/:pageId/unshare',
    // The owner's own view of a page (project canvas-html): person-only, and only a person's own computer answers.
    'POST /api/pages/:pageId/view-token',
  ],
];

/** The DorkOS Publish key (DOR-4841, PS5): a person's credential. */
const PUBLISHING_KEY_REFUSED: RefusedGroup = [
  'the DorkOS Publish key is a person’s credential, behind the person and front-door bars; no agent sets it',
  ['PUT /api/publishing-key', 'DELETE /api/publishing-key'],
];

/** The agent-shell doors (DOR-5645): they reach connected apps, and connections are the hub's. */
const AGENT_SHELL_REFUSED: RefusedGroup = [
  'an agent shell’s connected-app calls reach connections, which are the hub’s',
  ['POST /api/shell/connector-reads', 'POST /api/shell/connector-writes'],
];

/** The memory tidy doors (DOR-4308): person-only; they rewrite an agent's memory and keep its history. */
const MEMORY_TIDY_REFUSED: RefusedGroup = [
  'tidying an agent’s memory, undoing a tidy and setting its mode are a person’s (memory.tidy_*, person-only); agents edit their memory with their own tools',
  [
    'POST /api/agents/:agentId/memory-tidy/runs',
    'POST /api/agents/:agentId/memory-tidy/restores',
    'POST /api/agents/:agentId/memory-tidy/mode',
  ],
];

/**
 * Stopping a watch (DOR-3563): a person's at the home, as stopping a chat or a task is. An agent
 * stops its own chat's watches with `wakes_cancel`, on the in-session server.
 */
const WAKES_REFUSED: RefusedGroup = [
  'stopping a watch over HTTP is a person’s; an agent stops its own chat’s with wakes_cancel',
  ['DELETE /api/wakes/:registrationId'],
];

/** The watch test controls (DOR-3563), mounted only on a test server. */
const TEST_WAKES_REFUSED: RefusedGroup = [
  'test-mode watch controls, never an agent’s',
  ['POST /api/test/wakes/watch', 'POST /api/test/wakes/fire', 'POST /api/test/wakes/expire'],
];

/** Stopping a room's agents: the room itself takes it only from a person (`room-turn-control.ts`). */
const ROOM_HALTS_REFUSED: RefusedGroup = [
  'stopping a room’s agents is a person’s; the room refuses an agent that asks',
  ['POST /api/rooms/:id/halt', 'POST /api/rooms/:id/halt/:authorId'],
];

/** The groups above, in the census's refused list. */
export const MOVED_REFUSED: readonly RefusedGroup[] = [
  [
    'clearing the mark on an agent’s HEARTBEAT.md is the owner’s',
    ['POST /api/agents/:agentId/heartbeat/clear-mark'],
  ],
  CONNECTIONS_REFUSED,
  AGENT_SHELL_REFUSED,
  // The mini apps' ready gate (`routes/extensions-ready-gate.ts`) and the
  // marketplace's off-once-mini-apps-failed answer (`routes/marketplace-off.ts`):
  // middleware that only holds or refuses, and grants and writes nothing. Every
  // route behind them keeps its own line, and an agent computer refuses these too.
  [
    'middleware that only holds or refuses while mini apps load',
    [
      'ALL /api/connectors/mini-app-access',
      'ALL /api/connectors/mini-app-access/*',
      'ALL /api/ext/*',
      'ALL /api/extension-decisions',
      'ALL /api/extension-decisions/*',
      'ALL /api/extension-frame',
      'ALL /api/extension-frame/*',
      'ALL /api/extensions',
      'ALL /api/extensions/*',
      'ALL /api/marketplace',
      'ALL /api/marketplace/*',
    ],
  ],
  FILE_BROWSER_REFUSED,
  ROOM_FILES_REFUSED,
  PROGRAMS_REFUSED,
  PROGRAM_CLAIMS_REFUSED,
  SPACE_COMPUTERS_REFUSED,
  MAC_HOME_PATHS_REFUSED,
  LOCAL_COMPUTER_REFUSED,
  PREPARED_CHAT_CONTROLS_REFUSED,
  TELEMETRY_DESTINATIONS_REFUSED,
  TURN_USAGE_REFUSED,
  DIRECT_SENDS_REFUSED,
  PAGES_REFUSED,
  PUBLISHING_KEY_REFUSED,
  MEMORY_TIDY_REFUSED,
  WAKES_REFUSED,
  TEST_WAKES_REFUSED,
  ROOM_HALTS_REFUSED,
];
