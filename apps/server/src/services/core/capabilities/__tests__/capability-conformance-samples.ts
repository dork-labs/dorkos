/**
 * The sample input each capability gets in the conformance suite
 * (`capability-conformance.test.ts`): one per id whose input `{}` would not
 * parse, chosen so the call reaches its gate or its handler, and the deps of
 * the domains its boot registry carries only for their REST paths. Kept beside
 * the suite so the suite file stays under its line budget.
 *
 * @module services/core/capabilities/__tests__/capability-conformance-samples
 */
import { conformanceStartInputs } from './capability-conformance-starts.js';
import {
  conformanceConnectionSwitches,
  conformanceMountMoveSamples,
} from './capability-conformance-mount-samples.js';
import type { AgentToolDeps } from '../../agent-tool-kit/agent-tool-kit.js';

/**
 * Fake operator service handles: only the methods the invoked handlers call.
 * Relay and a chat-connection manager run, so the trace and chat-connection
 * tools, which `require` them (C9b), are composed, listed and checked like
 * every other capability.
 *
 * @param sandboxCwd - The sandbox folder the operator tools may touch.
 */
export function conformanceOperatorDeps(sandboxCwd: string): AgentToolDeps {
  return {
    defaultCwd: sandboxCwd,
    transcriptReader: {},
    activityService: { list: async () => ({ items: [], nextCursor: null }) },
    runtimeRegistry: { listRuntimes: () => [] },
    meshCore: {
      listWithPaths: () => [],
      getStatus: () => ({ totalAgents: 0, byProject: {} }),
      getTopology: () => ({ callerNamespace: '*', namespaces: [], accessRules: [] }),
    },
    adapterManager: { listAdapters: () => [], getAdapter: () => undefined },
    relayCore: { listEndpoints: () => [], getDispatchInboxTtlMs: () => 1 },
    traceStore: {
      getSpanByMessageId: () => undefined,
      getMetrics: () => ({ totalMessages: 0 }),
    },
  } as unknown as AgentToolDeps;
}

import type { CapabilityDeps } from '../capability-definition.js';

/**
 * Deps for domains the boot registry carries only for the REST paths they serve, so the docs/boot
 * parity check sees them. Kept here so the suite file stays under its line budget.
 *
 * @returns The chat, audit, pause, chat-connection read, Shape list, room list and direct-send
 *   domains' deps, each answering on its own.
 */
export function conformanceRestDeps(): Pick<
  CapabilityDeps,
  | 'chatMessageDeps'
  | 'auditDeps'
  | 'agentPauseDeps'
  | 'relaySetupReadDeps'
  | 'relayBusDeps'
  | 'relayConnectionDoorDeps'
  | 'programClaimDeps'
  | 'shapeListDeps'
  | 'roomListDeps'
  | 'directSendDeps'
> {
  return {
    // `GET /api/rooms` on the mount (DOR-4978): no rooms here, and no other community.
    roomListDeps: { list: async () => ({ rooms: [], warnings: [] }) },
    // `GET /api/shapes` (DOR-4978): a data directory with no Shapes installed.
    shapeListDeps: { dorkHome: '/nonexistent-conformance-home', activeShape: () => null },
    // The chat-connection setup reads on `/api/relay` (DOR-4978): nothing set up, routes starting.
    relaySetupReadDeps: {
      adapterManager: {
        listAdapters: () => [],
        getAdapter: () => undefined,
        getCatalog: () => [],
        getBindingStore: () => undefined,
        getBindingRouter: () => undefined,
        // Nothing to remove (`relay.remove_connection`): every id is refused before a hold.
        listUnparsedEntryIds: () => [],
        removeAdapter: async () => undefined,
        resolveAdapterName: (id: string) => id,
        // The chat route writes (A1 ruling R6): no agent registry, no bridging here.
        getMeshCore: () => undefined,
        getBridgeLifecycle: () => undefined,
      },
    },
    // Relay's message and connection doors (DOR-4978): an empty bus, no traces kept.
    relayBusDeps: {
      relayCore: {
        listMessages: () => ({ messages: [] }),
        getMessageDetail: () => null,
        listEndpoints: () => [],
        registerEndpoint: async (subject: string) =>
          ({ subject, hash: subject, maildirPath: '/nonexistent', registeredAt: '' }) as never,
        getDeadLetters: async () => [],
        removeDeadLetter: async () => undefined,
        getMetrics: () => ({ totalMessages: 0, byStatus: {}, bySubject: [] }),
      },
    },
    relayConnectionDoorDeps: {
      adapterManager: conformanceConnectionSwitches,
    },
    // `/api/program-claims` (DOR-5463): no call here is a program, so the program bar refuses each.
    programClaimDeps: { service: {} as never },
    // `GET /api/chat-messages/{messageId}` (DOR-3040): no call here has a chat, so each refuses.
    chatMessageDeps: { service: {} as never, read: {} as never },
    // `POST /api/messages` and `/api/runs/{runId}` (DOR-5319): no call here has a caller, so each
    // refuses `caller_unidentified` before it reads any of these.
    directSendDeps: {} as never,
    // `GET /api/audit/integrity` (spec `audit-trail`).
    auditDeps: {
      log: {
        verify: () => ({ ok: true, checked: 0, lastSeq: 0, lastHash: '0'.repeat(64) }),
        query: () => ({ events: [], more: false }),
        getWithLinks: () => undefined,
        timeline: () => ({ events: [], more: false }),
      },
    },
    // `/api/agents/{agentId}/pause|resume` and `/api/agents/pauses` (spec `audit-trail` PR5).
    agentPauseDeps: {
      pauses: {
        pause: async () => ({ agentId: 'a', paused: true, changed: true }),
        resume: () => ({ agentId: 'a', paused: false, changed: true }),
        list: () => [],
      },
    },
  };
}

/** What the samples need from the suite's own world. */
export interface ConformanceSampleWorld {
  /** The sandbox folder the operator tools may touch. */
  sandboxCwd: string;
  /** The room the suite creates, by id. */
  roomId: string;
  /** The same room, by slug. */
  roomSlug: string;
}

/**
 * The sample inputs, keyed by capability id.
 *
 * @param fixture - The suite's sandbox folder and room.
 * @returns The inputs for `capabilityConformance`'s `sampleInputs`.
 */
export function conformanceSampleInputs(
  fixture: ConformanceSampleWorld
): Record<string, Record<string, unknown>> {
  return {
    'operator.update_agent': { cwd: fixture.sandboxCwd, displayName: 'Conformance' },
    // Published pages: no DorkOS Publish address is set here, so each answers no_account.
    'page.preview': { pageId: 'conformance-page' },
    'page.get': { pageId: 'conformance-page' },
    'page.update': {
      pageId: 'conformance-page',
      expectDigest: 'a'.repeat(64),
      expect: {
        waysIn: { list: false, password: false, link: false },
        newestVersion: 1,
        pinnedVersion: null,
        shownDigest: 'a'.repeat(64),
        passwordGeneration: 0,
      },
    },
    'page.take_down': { pageId: 'conformance-page' },
    'page.share_password': { pageId: 'conformance-page' },
    'page.share_link': { pageId: 'conformance-page' },
    'page.list_add': { pageId: 'conformance-page', add: { kind: 'domain', value: 'example.com' } },
    'page.opens': { pageId: 'conformance-page' },
    'page.new_password': { pageId: 'conformance-page' },
    'page.unshare': { pageId: 'conformance-page' },
    'page.publish': {
      source: { kind: 'web_files', path: 'conformance' },
      expectDigest: 'a'.repeat(64),
    },
    // The tasks tools (C9a): the smallest valid call of each; the registry composes no task
    // store here, so each answers that Tasks is off, or its gate refuses it first.
    'tasks.create_task': { name: 'Conformance', prompt: 'x', reason: 'conformance' },
    'tasks.update_task': { id: 'conformance-task' },
    'tasks.delete_task': { id: 'conformance-task' },
    'tasks.get_run_history': { schedule_id: 'conformance-task' },
    // The chat-connection tools (C9b): the registry composes no chat-connection manager,
    // so each answers that chat connections are off.
    'relay.enable_adapter': { id: 'conformance-connection' },
    'relay.disable_adapter': { id: 'conformance-connection' },
    // The trace tools (C9b): the stub store holds no trace, so the read answers that.
    'relay.get_trace': { messageId: 'conformance-message' },
    // The relay messaging and chat route tools (C9b): with no binding store each answers that
    // chat connections are off, and a note with nothing wired to reach answers that.
    'relay.notify_user': { message: 'Conformance' },
    'relay.create_binding': { adapterId: 'conformance-connection', agentId: 'conformance-agent' },
    'relay.delete_binding': { id: 'conformance-route' },
    // The account tools and create_agent (C9b): with nothing wired, each answers that.
    'runtimes.probe_account_usage': { account: 'default' },
    'runtimes.read_account_usage_breakdown': { account: 'default' },
    // A lower: never asks, so the handler runs and writes (DOR-3441 follow-up).
    'runtimes.set_max_agent_chats': { value: 4 },
    'agents.create_agent': { name: 'conformance-agent' },
    ...conformanceStartInputs(fixture.sandboxCwd),
    // The mini app builder tools (C9b): with no extension manager, each answers that.
    'extensions.create_extension': { name: 'conformance-card' },
    'extensions.test_extension': { id: 'conformance-card' },
    // The agent directory tools (C9b): the smallest valid call of each.
    'mesh.discover_agents': { roots: [fixture.sandboxCwd] },
    'mesh.register_folder': { path: fixture.sandboxCwd },
    'mesh.deny_path': { path: fixture.sandboxCwd },
    'mesh.unregister_agent': { agentId: 'conformance-agent' },
    'mesh.inspect_agent': { agentId: 'conformance-agent' },
    // Destructive, and `nopeContent` is REQUIRED — a fixture without it fails the
    // Zod parse before the gate ever runs, which would read as "the gate did not
    // refuse this" (DOR-1698).
    'operator.update_agent_boundaries': { cwd: fixture.sandboxCwd, nopeContent: 'Never do that.' },
    // Destructive, and `path` and `content` are required for the same reason (DOR-4266).
    'operator.update_agent_config': {
      cwd: fixture.sandboxCwd,
      path: 'settings.json',
      content: '{}',
    },
    'operator.config_patch': { patch: { ui: { sidebar: { collapsed: true } } } },
    // Both sidebar verbs need a PARSEABLE fixture — `group` and `items` are
    // required, so `{}` would raise a ZodError and read as a wiring failure. The
    // section named here does not exist and `createIfMissing` is absent, so each
    // reaches its handler and answers the structured SIDEBAR_GROUP_NOT_FOUND:
    // wired and reachable, which is what this suite asks, without writing to the
    // config store the whole suite shares (DOR-2055).
    'operator.sidebar_add_to_group': {
      group: 'no-such-conformance-section',
      items: [{ kind: 'agent', path: fixture.sandboxCwd }],
    },
    'operator.sidebar_remove_from_group': {
      group: 'no-such-conformance-section',
      items: [{ kind: 'agent', path: fixture.sandboxCwd }],
    },
    // The audit reads need their required ids to parse; each then answers its
    // own structured NOT_FOUND / TRANSCRIPT_PRIVATE from the stub log.
    'audit.get': { id: 'no-such-conformance-event' },
    'audit.account_timeline': { accountId: 'no-such-conformance-account' },
    'audit.transcript_read': { sessionId: 'no-such-conformance-session' },
    'marketplace.get': { name: 'nonexistent-conformance-pkg' },
    // Nothing is installed in the sandbox, so the handler answers its own `MARKETPLACE_NOT_FOUND`.
    'marketplace.read_installed': { name: 'nonexistent-conformance-pkg' },
    'marketplace.recommend': { context: 'observability for a next.js app' },
    'marketplace.install': { name: 'nonexistent-conformance-pkg' },
    'marketplace.uninstall': { name: 'nonexistent-conformance-pkg' },
    // Destructive with a required `path`: parseable, so the gate (not a ZodError)
    // answers. A call past the gate meets the stub's structured refusal.
    'marketplace.link': { path: '/nonexistent-conformance-folder' },
    'marketplace.create_package': {
      name: 'conformance-pkg',
      type: 'plugin',
      description: 'A conformance fixture package.',
    },
    'connector.recommend': { service: 'gmail' },
    // Every mcp verb needs a PARSEABLE fixture: the destructive writes so the gate
    // (not a ZodError) refuses them, and the observe/act verbs so they reach the
    // handler and answer with a structured AGENT_NOT_FOUND (the locator has no
    // agent). All are keyed by agent id (spec §5).
    // No identity in a conformance invocation, so the handler answers its own
    // `no-agent` refusal — wired and reachable, which is what this suite asks.
    'memory.write': { action: 'add', text: 'a conformance note' },
    // The pause verbs reach the (stub) pause service with a parseable id.
    'agent.pause': { agentId: 'conformance-agent' },
    'agent.resume': { agentId: 'conformance-agent' },
    'agent.get_send_policy': { agentId: '01J0000000000000000000000A' },
    // A room the operator is in, so the link reaches the real rooms service and opens it.
    'link.resolve': { uri: `dork:room:${fixture.roomId}` },
    // No such to-do, so the handler answers its own `TODO_NOT_FOUND`.
    'todos.view_card': { id: 'conformance-no-such-todo' },
    // The chat reads (DOR-4978): an id that is not a chat id, so each answers its own
    // `CHAT_ID_INVALID` without reading a store.
    'sessions.get_runtime_type': { id: 'conformance-not-a-chat-id' },
    'sessions.get_settings': { id: 'conformance-not-a-chat-id' },
    'sessions.interrupt': { id: 'conformance-not-a-chat-id' },
    'sessions.stop_task': { id: 'conformance-not-a-chat-id', taskId: 'conformance-task' },
    'chat.stop_background_work': { id: 'conformance-not-a-chat-id' },
    'sessions.queue': { id: 'conformance-not-a-chat-id' },
    'sessions.report_stream_health': { id: 'conformance-not-a-chat-id' },
    'sessions.get_chat_activity': { id: 'conformance-not-a-chat-id' },
    'sessions.get_limit_history': { id: 'conformance-not-a-chat-id' },
    'sessions.get': { id: 'conformance-not-a-chat-id' },
    'sessions.get_continue_options': { sessionId: 'conformance-not-a-chat-id' },
    // No Tasks running in conformance, so the handler answers its own `TASKS_UNAVAILABLE`.
    'tasks.view_run': { id: 'conformance-no-such-run' },
    'tasks.view_connector_reads': { id: 'conformance-no-such-task' },
    // A person's writes, valid input for each; the person-only door refuses the anonymous call.
    'todos.add_as_person': { what: 'Conformance', assignee: { kind: 'person', account: 'owner' } },
    'todos.change_as_person': { id: 'conformance-no-such-todo', state: 'kept' },
    'todos.run_again_as_person': { id: 'conformance-no-such-todo' },
    'todos.change_promise': { id: 'conformance-no-such-promise', state: 'kept' },
    'todos.confirm_promise': { id: 'conformance-no-such-promise', answer: 'yes' },
    // A folder that is not there, so the handler answers its own `FOLDER_MISSING`.
    'directory.browse': { path: '/conformance-no-such-folder' },
    // Valid input; the person bar refuses the anonymous call before it runs.
    'directory.create': { parentPath: '/conformance-no-such-folder', folderName: 'conformance' },
    // Paths outside the boundary, so each answers its own path refusal.
    'diff.baseline': { cwd: '/conformance', path: 'a.ts', sessionId: 'conformance-chat' },
    'diff.advance_baseline': { cwd: '/conformance', path: 'a.ts', sessionId: 'conformance-chat' },
    'diff.pending': { cwd: '/conformance', sessionId: 'conformance-chat' },
    'diff.revert': { cwd: '/conformance', path: 'a.ts', sessionId: 'conformance-chat' },
    'documents.list_docs': { cwd: '/conformance' },
    'documents.find_doc': { cwd: '/conformance', target: 'conformance' },
    // The file browser and a folder's MCP servers (DOR-4978): each read refuses a folder outside
    // the boundary; each person-only door refuses the anonymous call before it runs.
    'files.read_text': { cwd: '/conformance-no-such-folder', path: 'a.md' },
    'files.save': { cwd: '/conformance-no-such-folder', path: 'a.md', content: 'x' },
    'files.create': { cwd: '/conformance-no-such-folder', path: 'a.md', type: 'file' },
    'files.delete': { cwd: '/conformance-no-such-folder', path: 'a.md' },
    'files.rename': { cwd: '/conformance-no-such-folder', from: 'a.md', to: 'b.md' },
    'files.copy': { cwd: '/conformance-no-such-folder', from: 'a.md', to: 'b.md' },
    'files.reveal': { cwd: '/conformance-no-such-folder', path: 'a.md' },
    'mcp.config': { path: '/conformance-no-such-folder' },
    'files.list': { cwd: '/conformance-no-such-folder' },
    'files.list_tree': { cwd: '/conformance-no-such-folder' },
    // The agents' queue tools: with no identity each refuses `NO_AGENT`; configure meets the gate.
    'work-queue.read_agent': { agentId: 'conformance-agent' },
    'work-queue.configure': {
      before: { enabled: false, target: 1 },
      changes: { enabled: true },
    },
    // No workspace subsystem here, so the pin answers its own `WORKSPACE_NOT_FOUND`.
    'workspaces.pin': { id: 'conformance-workspace', pinned: true },
    'marketplace.review_held_back': { name: 'nonexistent-conformance-pkg' },
    'marketplace.check_files': { name: 'nonexistent-conformance-pkg' },
    // No source by that name, so the refresh answers its own `MARKETPLACE_SOURCE_NOT_FOUND`.
    'marketplace.create_source_refresh': { name: 'nonexistent-conformance-source' },
    // Outside a beat, so the handler answers its own `NOT_A_BEAT` refusal.
    'heartbeat.end_beat': { summary: 'A conformance beat.' },
    // A valid answer; the person-only door refuses the anonymous call before it runs.
    'heartbeat.choose_triage_credits': { useCredits: false },
    // The account doors, each with its required fields; the person-only door refuses the
    // anonymous call before it runs.
    'cloud.assign_seat': { seatId: 'conformance-seat', subject: { kind: 'user', id: 'u1' } },
    'cloud.open_billing_page': { page: 'portal' },
    'cloud.start_community': { idempotencyKey: 'conformance-key', name: 'Conformance' },
    'cloud.take_community_claim_link': { communityId: 'conformance-space' },
    'cloud.keep_community': { communityId: 'conformance-space', expectedHeldCommunityIds: [] },
    'cloud.restore_community': { communityId: 'conformance-space' },
    // The runtime setup reads, each with its required field; the person-only door refuses
    // the anonymous call before it runs.
    'runtimes.account_usage': { runtime: 'claude-code' },
    'runtimes.key_status': { type: 'claude-code' },
    // A chat id that does not parse, so the debug read answers its own `DEBUG_CHAT_ID_INVALID`.
    'debug.chat_spine': { sessionId: 'conformance-not-a-chat-id' },
    // A room and a delivery nothing knows: each diagnostic read answers empty (DOR-4978).
    'debug.room_bindings': { roomId: 'conformance-room' },
    'debug.relay_trace': { traceId: 'conformance-trace' },
    // Relay's message and connection doors (DOR-4978): nothing has these ids, no traces kept.
    'relay.get_message': { messageId: 'conformance-message' },
    'relay.get_message_trace': { messageId: 'conformance-message' },
    'relay.add_mailbox': { subject: 'conformance.mailbox' },
    'relay.turn_off_connection': { id: 'conformance-connection' },
    'relay.list_connection_events': { id: 'conformance-connection' },
    'relay.list_connection_chats': { id: 'conformance-connection' },
    // One agent's reads and a persona move on `/api/agents/*` (DOR-4978). The person-only
    // ones refuse the anonymous call before they run; the permission reads answer that
    // DorkOS is still starting (no reader set).
    'heartbeat.view_page': { id: 'conformance-agent' },
    'agent.migrate_persona': { path: '/conformance' },
    'agent.current': { path: '/conformance' },
    'permissions.view_agent': { id: 'conformance-agent' },
    'permissions.view_agent_level': { id: 'conformance-agent' },
    'permissions.view_history': {},
    'permissions.list_owner_made': {},
    'permissions.view_outside_text': {},
    'permissions.view_agent_outside_text': { id: 'conformance-agent' },
    'permissions.view_trusted_sources': {},
    'permissions.view_mcp_trust_candidates': {},
    'permissions.set_preset': { preset: 'careful', surface: 'settings' },
    'permissions.set_defaults': { areas: { tasks: 'ask' }, surface: 'settings' },
    'permissions.undo_change': { eventId: 'conformance-event' },
    // Valid input; each person-only door refuses the anonymous call before it runs.
    'mcp.check_global_args': { args: ['--verbose'] },
    'mcp.add_global_server': {
      name: 'conformance-srv',
      connection: { transport: 'stdio', command: 'npx', args: ['-y', 'conformance-mcp@1.0.0'] },
    },
    'mcp.replace_global_server': {
      server: 'conformance-srv',
      name: 'conformance-srv',
      connection: { transport: 'stdio', command: 'npx', args: ['-y', 'conformance-mcp@1.0.0'] },
    },
    'mcp.remove_global_server': { name: 'conformance-srv' },
    'mcp.set_global_server_access': { server: 'conformance-srv', enabled: false },
    // The chat-connection setup reads (DOR-4978): nothing has these ids.
    'relay.get_connection': { id: 'conformance-connection' },
    'relay.get_chat_route': { id: 'conformance-route' },
    // Changing and widening a chat route (A1 ruling R6): routes are still starting here.
    'relay.update_binding': { id: 'conformance-route', label: 'Conformance' },
    'relay.widen_binding': { bindingId: 'conformance-route', canInitiate: true },
    // The claim feed (DOR-4978): nothing has these ids.
    'relay.ignore_unclaimed_chat': { id: 'conformance-chat' },
    'relay.block_unclaimed_chat': { id: 'conformance-chat' },
    'relay.leave_unclaimed_chat': { id: 'conformance-chat' },
    // Behind the person bar: refused before the handler without the mount's pass (DOR-5313).
    'program.create': { name: 'Conformance' },
    'program.update': { programId: 'conformance-key', name: 'Conformance' },
    'program.revoke': { programId: 'conformance-key' },
    // Behind the account-decision bar: refused before the handler without the mount's proof.
    'connectors.disconnect_impact': { connectionId: 'conformance-connection' },
    'connectors.set_spending_limit': { limit: '40000000' },
    'connectors.set_spending_price': { toolkit: 'github', price: '300000' },
    // The person's Claude sign-in list (DOR-4978), behind the account-owner bar.
    'runtimes.add_never_use_organization': {
      orgId: '22222222-2222-4222-8222-222222222222',
      label: 'Conformance',
    },
    'runtimes.remove_never_use_organization': { id: '22222222-2222-4222-8222-222222222222' },
    'runtimes.add_never_use_folder': { accountId: 'conformance-account' },
    'runtimes.remove_never_use_folder': { id: 'conformance-account' },
    'runtimes.confirm_signin': { id: 'conformance-account' },
    'connectors.rename_connection': { connectionId: 'conformance-connection', label: 'Work' },
    'connectors.remove_connection': { connectionId: 'conformance-connection' },
    'connectors.get_sign_in': { flowId: 'conformance-flow' },
    'connectors.get_review': { reviewRequestId: 'conformance-review' },
    'connectors.get_agent_request_sign_in': {
      requestId: 'conformance-request',
      flowId: 'conformance-flow',
    },
    'connectors.stop_every_agent_share': { connectionId: 'conformance-connection' },
    'connectors.leave_agent_out': { connectionId: 'conformance-connection', agentId: 'agent-a' },
    'connectors.list_usage': {},
    'connectors.let_agent_back_in': { connectionId: 'conformance-connection', agentId: 'agent-a' },
    'connectors.list_agent_allowances': { connectionId: 'conformance-connection' },
    'connectors.list_allowance_teams': {
      connectionId: 'conformance-connection',
      agentId: 'conformance-agent',
    },
    'connectors.allow_agent_writes': {
      connectionId: 'conformance-connection',
      agentId: 'agent-a',
      scope: 'linear-issues',
      teams: ['team-a'],
    },
    'connectors.stop_agent_allowance': {
      connectionId: 'conformance-connection',
      agentId: 'agent-a',
    },
    'connectors.apply_reconciliation': { previewId: 'conformance-preview', grants: [] },
    'connectors.list_agent_requests': {},
    'connectors.get_agent_request': { requestId: 'conformance-request' },
    'connectors.preview_reconciliation': { connectionId: 'conformance-connection' },
    'connectors.reverse_access_change': { changeId: 'conformance-change' },
    'connectors.list_app_actions': {
      toolkit: 'gmail',
      providerInstanceId: 'conformance-provider',
    },
    'connectors.answer_agent_request': { requestId: 'conformance-request', decision: 'denied' },
    'connectors.start_agent_request_sign_in': {
      requestId: 'conformance-request',
      providerInstanceId: 'conformance-provider',
    },
    'connectors.list_every_agent_grants': {},
    'connectors.list_agent_connections': { agentId: 'agent-a' },
    'connectors.list_session_connections': { sessionId: 'conformance-session' },
    'connectors.list_reviews': {},
    'connectors.list_exclusions': { connectionId: 'conformance-connection' },
    'connectors.list_connections': {},
    'connectors.get_connection': { connectionId: 'conformance-connection' },
    'connectors.disconnect_connection': { connectionId: 'conformance-connection' },
    'connectors.pause_connection': { connectionId: 'conformance-connection' },
    // The owner's access doors (DOR-4978): refused before any service runs.
    'connectors.get_owner_access_change': { changeId: 'conformance-change' },
    'connectors.get_writes_back': { connectionId: 'conformance-connection' },
    'connectors.revoke_mini_app_access': { approvalId: 'conformance-approval' },
    'connectors.set_chat_connection': {
      sessionId: 'conformance-session',
      connectionId: 'conformance-connection',
      on: false,
    },
    // Behind the person bar: refused before the handler without the mount's pass.
    'extensions.dismiss_approval': {
      id: 'conformance-ext',
      path: '/x/conformance-ext',
      version: '1.0.0',
    },
    'extensions.remove': { id: 'conformance-ext' },
    'extensions.forget_approval': { id: 'conformance-ext' },
    'extensions.restart': { id: 'conformance-ext' },
    // The Inbox and push doors refuse a caller the mount handed no answer about (DOR-4978).
    'notifications.mark_read': { id: 'conformance-notification' },
    'push.remove_subscription': { id: 'conformance-device' },
    // A port is required; the conformance probe finds nothing listening.
    'workbench.check_port': { port: 9 },
    // A terminal id; closing one that is not open answers the same (DOR-4978).
    'terminal.close': { id: 'conformance-terminal' },
    // An absolute path is required; the conformance read finds no folder there.
    'harness.status': { projectPath: '/conformance-no-such-project' },
    // The profile and read-state doors refuse a call with no room author (DOR-4978).
    'profile.link_identity': { authorId: 'conformance-author' },
    'profile.unlink_identity': { authorId: 'conformance-author' },
    'read-cursors.advance': { kind: 'session', id: 'conformance-session', lastReadSeq: 1 },
    'read-cursors.get': { kind: 'session', id: 'conformance-session' },
    // A member's rooms (DOR-4978): no reader wired and no HTTP fact here, so an agent's refusal.
    'team.member_rooms': { memberId: 'conformance-member' },
    // One agent's reads (DOR-4978): no agent by that id, so each answers its not-found refusal.
    'mesh.get_agent': { agentId: 'conformance-agent' },
    'mesh.list_reachable_agents': { agentId: 'conformance-agent' },
    'mesh.agent_health': { agentId: 'conformance-agent' },
    // A canvas document's reads need its id, and a receipt its event's (DOR-5595).
    'canvas.read_doc_channel': { id: 'conformance-doc' },
    'canvas.get_doc_event': { id: 'conformance-doc', eventId: 'conformance-event' },
    'canvas.list_doc_routes': { id: 'conformance-doc' },
    'canvas.list_doc_work': { id: 'conformance-doc' },
    'canvas.list_doc_file_saves': { id: 'conformance-doc' },
    'mcp.check_global_tools': { name: 'conformance-srv' },
    // The lists refuse a caller the mount handed no answer about (DOR-4978).
    'mcp.list_global_allows': { name: 'conformance-srv' },
    // A mini app folder change to none, and a workspace's ports for a folder in none (DOR-4978).
    'extensions.follow_folder': { cwd: null },
    'workspaces.read_ports': { path: '/nonexistent-conformance-folder' },
    // One workspace by id or by a folder: no workspace subsystem here, so each answers
    // its own `WORKSPACE_READ_FAILED` (DOR-4978).
    'workspaces.get': { id: 'conformance-workspace' },
    'workspaces.lookup': { path: '/nonexistent-conformance-folder' },
    // A person's own templates (DOR-4978): a built-in's id, refused before the catalog is read.
    'templates.create': {
      id: 'blank',
      name: 'B',
      description: '',
      source: '',
      category: 'general',
    },
    'templates.delete': { id: 'blank' },
    'mcp.undo_global_allow': {
      name: 'conformance-srv',
      agentId: 'conformance-agent',
      rule: 'mcp__conformance-srv',
    },
    // A chat id is required, so `{}` would be a ZodError. With no run record
    // wired here, the handler answers its own `NOT_READY` refusal.
    'runs.chat_runs': { id: '00000000-0000-4000-8000-0000000c0a55' },
    // A watch id is required. With no run record wired here, it answers its own `NOT_READY`.
    'wakes.cancel': { registrationId: '01JZZZZZZZZZZZZZZZZZZZZZZZ' },
    // A computer's id is required. With no records installed here, each answers its own
    // `NOT_READY`; the rename refuses the caller first (W5).
    'space-computers.get': { hostId: '01JZZZZZZZZZZZZZZZZZZZZZZZ' },
    'space-computers.rename': { hostId: '01JZZZZZZZZZZZZZZZZZZZZZZZ', name: 'Probe' },
    // An agent or chat is required. No agent is registered and no work graph is
    // installed here, so each answers its own `WORK_GRAPH_AGENT_NOT_FOUND` or `NOT_READY`.
    // The chat domain (DOR-3040): no calling chat here, so each one refuses.
    'chat.send': { to: 'conformance-chat', message: 'A probe.' },
    'chat.read': { chat: 'conformance-chat' },
    'chat.stop': { chat: 'conformance-chat' },
    'chat.view_received_message': { messageId: 'conformance-message' },
    'work-graph.agent_chats': { agentId: '01JCONFORMANCEAGENT0000000' },
    'work-graph.agent_work': { agentId: '01JCONFORMANCEAGENT0000000' },
    'work-graph.chat_tree': { chatId: 'conformance-chat' },
    'work-graph.chat_work': { chatId: 'conformance-chat' },
    'work-graph.work_item_chats': { ref: 'DOR-1' },
    'work-claims.create_program_claim': { ref: 'DOR-1', note: 'a probe' },
    'work-claims.delete_program_claim': { ref: 'DOR-1' },
    // Anonymous here, so the handler refuses with its own structured error
    // (there is no agent to scope the request to), which is what "wired" means.
    'permissions.request_access': {
      action: 'capabilities.list',
      arguments: {},
      reason: 'a conformance probe',
    },
    // A floor-area action: nothing lets it run without a person's yes, so the
    // gate answers before the handler, which is the wiring this proves.
    'permissions.change': { target: 'everyone', area: 'tasks', state: 'ask' },
    'mcp.list': { agentId: 'conformance-agent' },
    'mcp.add': {
      agentId: 'conformance-agent',
      name: 'conformance-srv',
      connection: { transport: 'stdio', command: 'node', args: [], env: {} },
    },
    'mcp.import': { agentId: 'conformance-agent', name: 'conformance-srv' },
    'mcp.update': { agentId: 'conformance-agent', name: 'conformance-srv', enabled: false },
    'mcp.remove': { agentId: 'conformance-agent', name: 'conformance-srv' },
    'mcp.enable': { agentId: 'conformance-agent', name: 'conformance-srv' },
    'mcp.disable': { agentId: 'conformance-agent', name: 'conformance-srv' },
    'mcp.test': { agentId: 'conformance-agent', name: 'conformance-srv' },
    // Sign-in verbs (DOR-942): act-tier, so they reach the handler and answer with
    // a structured error — the mcpDeps here carry no OAuth engine, so signin fails
    // as SIGNIN_UNAVAILABLE after the agent lookup, and poll as the same.
    'mcp.signin': { agentId: 'conformance-agent', name: 'conformance-srv' },
    'mcp.poll_signin': { flowId: 'conformance-flow' },
    'mcp.set_client': {
      agentId: 'conformance-agent',
      name: 'conformance-srv',
      clientId: 'conformance-client',
    },
    // The rooms verbs, against the harness room above. No identity travels in a
    // conformance invocation and login is off, so `callerAuthor` resolves the
    // operator — who is a member of that room — and each verb reaches its handler
    // and really runs. A verb that stopped being wired would raise an
    // unstructured throw here rather than a `RoomError`, which is the failure
    // this suite is asking about.
    'rooms.post': { roomId: fixture.roomId, text: 'a conformance message' },
    'rooms.react': { roomId: fixture.roomId, entryId: 'conformance-entry', emoji: '👍' },
    // The two repo verbs, against `roomMerges` above. The conformance channel has
    // no files, so both reach the real service and answer the structured
    // `NOT_A_PROJECT_ROOM` — which is what "wired" looks like here. A merge that
    // could really run would need a git repo on disk, and this suite is asking
    // whether the verb is reachable, not whether git works.
    'rooms.merge': { roomId: fixture.roomId, summary: 'a conformance merge' },
    'rooms.set_up_files': { roomId: fixture.roomId },
    'rooms.repo_status': { roomId: fixture.roomId },
    // The agent computer, DorkOS account and room control doors this lane moved (DOR-4978).
    ...conformanceMountMoveSamples(fixture.roomId),
    'rooms.handoff_status': { handoffId: 'a-conformance-hand-off' },
    'rooms.read_history': { roomId: fixture.roomId, limit: 5 },
    'rooms.search_history': { roomId: fixture.roomId, query: 'conformance' },
    'rooms.list_member_rooms': {},
    'rooms.search_member_rooms': { query: 'conformance' },
    'rooms.get_room': { roomId: fixture.roomId },
    // A REAL filter, deliberately. `find_room` would have passed this suite with
    // `{}` too — but only by accident: its no-filter guard answers a typed
    // MISSING_FILTER, which reads as "structured refusal, therefore wired" while
    // never reaching the service at all. Naming the room's own `#slug` makes the
    // invocation do the thing the suite is asking about, and exercises the sigil
    // that `normalizeRoomNameNeedle` strips on the way in.
    'rooms.find_room': { name: `#${fixture.roomSlug}` },
    // The verbs that ARRANGE rooms, in the Rooms permission area. Every one of
    // these must PARSE and then be refused by the PERMISSION, not by a ZodError —
    // the invoke check reads an unstructured throw as a wiring failure. So each
    // fixture is a request that would really run if Rooms were Allowed, and each
    // names the harness room the reads above use.
    //
    // Nothing in this file wires the permission config, and that is the point:
    // unwired, no preset is chosen (Unchanged), where Rooms is Blocked.
    'rooms.create': { kind: 'channel', title: 'Conformance opened' },
    'rooms.add_members': { roomId: fixture.roomId, members: ['@conformance'] },
    'rooms.remove_members': { roomId: fixture.roomId, members: ['@conformance'] },
    'rooms.update': { roomId: fixture.roomId, topic: 'what this room is for' },
    'rooms.leave': { roomId: fixture.roomId },
    'rooms.archive': { roomId: fixture.roomId },
    // The canvas read (DOR-1999), against the same harness room. With no
    // `documentId` it LISTS what is on the table, which is the arm that needs no
    // document to exist — so the verb really runs and answers `{ documents: [] }`
    // rather than a structured refusal that would read as "wired" without ever
    // reaching the service.
    'rooms.read_canvas': { roomId: fixture.roomId },
    // Re-seat (Re-seat P0). The options read reaches the real service, which
    // answers the structured MEMBER_NOT_FOUND for an agent the harness room does
    // not hold; the move, in the Rooms area, is refused by the permission first.
    'rooms.reseat_options': { roomId: fixture.roomId, agentId: 'conformance-agent' },
    'rooms.reseat': { roomId: fixture.roomId, agentId: 'conformance-agent' },
    // The SESSION canvas read (spec `canvas-agent-seat` §1.8). Its input is a
    // document id and nothing else — there is no session argument, which is the
    // whole security property — so the conformance call runs the handler with no
    // session in context and gets the sentence that says so (a wiring fault would throw).
    'ui.read_canvas_document': { documentId: 'conformance-document' },
    'canvas.read_session_document': { documentId: 'conformance-document' }, // refuses: no sub-call
    'canvas.read_session_state': {}, // refuses: no sub-call
    'rooms.read_room_canvas_state': { roomId: 'conformance-room' }, // refuses: no sub-call
    'rooms.read_canvas_folders': { roomId: 'conformance-room' }, // refuses: no sub-call
    'rooms.apply_canvas_command': {
      roomId: 'conformance-room',
      command: { action: 'close_canvas' },
    }, // refuses: no sub-call
    'ui.configure_doc_channel': { documentId: 'conformance-document', channel: { routes: [] } },
    'ui.approve_doc_route': {
      documentId: 'conformance-document',
      routeId: 'route',
      expiresAt: '2026-10-02T00:00:00.000Z',
    },
    'ui.revoke_doc_route': { documentId: 'conformance-document', grantId: 'grant' },
    'ui.send_canvas_event': {
      documentId: 'conformance-document',
      eventId: '00000000-0000-4000-8000-000000000001',
      type: 'task.updated',
      payload: {},
    },
    'ui.patch_canvas_state': {
      documentId: 'conformance-document',
      eventId: '00000000-0000-4000-8000-000000000002',
      expectedStateRev: 0,
      operations: [{ op: 'set', path: '/checked', value: true }],
    },
    // The rest of the `ui` domain (spec `canvas-agent-seat` §5). None of them
    // takes a session argument — the surface supplies that, which is the whole
    // security property — so every one of these runs with no session in context
    // and answers the sentence that says so. That IS the verb really running: a
    // wiring fault would throw instead.
    //
    // Each fixture is a call that would really do something if a window were
    // there, so a schema that stopped advertising an argument reds here too.
    'ui.control': { action: 'show_toast', message: 'conformance', level: 'info' },
    'ui.state': {},
    'ui.read_console': { level: 'error', limit: 5 },
    'ui.read_network': { status: 'failed', limit: 5 },
    'ui.screenshot': {},
    'ui.click': { role: 'button', name: 'Continue' },
    'ui.type': { selector: '#email', text: 'conformance@example.test' },
    'ui.press': { key: 'Enter' },
    'ui.scroll': { to: 'bottom' },
    'ui.wait_for': { text: 'Done', timeoutMs: 1_000 },
    'ui.read_page': {},
    'ui.record_start': {},
    'ui.record_stop': {},
  };
}
