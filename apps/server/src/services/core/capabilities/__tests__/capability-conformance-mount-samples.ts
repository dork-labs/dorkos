/**
 * Conformance sample inputs for the doors DOR-4978 moved onto the capability mount: the agent
 * computer's desktop action, the DorkOS account's organization and move doors, and a person's
 * room controls; and the direct-send doors (DOR-5319), HTTP only too. Kept beside
 * `capability-conformance-samples.ts`, which spreads them in.
 */

/**
 * The chat-connection switches the connection doors call (turn off, turn back on): every
 * call answers nothing, so each door reaches its own refusal or its no-op.
 */
export const conformanceConnectionSwitches = {
  reload: async () => undefined,
  disable: async () => undefined,
  enable: async () => undefined,
  getAdapter: () => undefined,
  resolveAdapterName: (id: string) => id,
  // Chat routes are still starting: testing one refuses with its own answer.
  getBindingStore: () => undefined,
  getBindingRouter: () => undefined,
};

/** An empty message bus: no mailbox but the ones added, no messages and no counts. */
export const conformanceRelayBus = {
  listMessages: () => ({ messages: [] }),
  getMessageDetail: () => null,
  getDeliveryReceipt: () => null,
  listEndpoints: () => [],
  registerEndpoint: async (subject: string) =>
    ({ subject, hash: subject, maildirPath: '/nonexistent', registeredAt: '' }) as never,
  unregisterEndpoint: async () => false,
  readInbox: async () => ({ messages: [] }),
  getDeadLetters: async () => [],
  removeDeadLetter: async () => undefined,
  getMetrics: () => ({ totalMessages: 0, byStatus: {}, bySubject: [] }),
};

/** A chat no store holds. */
const NO_CHAT = '00000000-0000-4000-8000-000000000000';

/**
 * Each door's sample input. Below the mount, with no agent computer, account or room caller,
 * each answers or refuses on its own, structured, as the suite asks of a wired capability.
 *
 * @param roomId - The conformance channel's id.
 */
export function conformanceMountMoveSamples(
  roomId: string
): Record<string, Record<string, unknown>> {
  return {
    'computers.return_control': { leaseId: 'conformance-lease' },
    // Where an agent runs: no such agent here, and moving one refuses the caller first (W18).
    'agents.placement': { agentId: 'probe' },
    'agents.place': { agentId: 'probe', hostId: '01JZZZZZZZZZZZZZZZZZZZZZZZ' },
    'workbench.check_frame_scripts': { kind: 'proxy', port: 9, path: '/' },
    // One desktop action: no agent computer is mounted here, so it answers unavailable.
    'computers.send_input': {
      kind: 'pointer',
      action: 'move',
      x: 1,
      y: 1,
      leaseId: 'conformance-lease',
      generation: 1,
    },
    // Installing, updating, linking and removing a package, and applying a Shape: with no pass
    // from the mount each is an agent's call, decided as the older action it stands for.
    'marketplace.install_package': { name: 'nonexistent-conformance-pkg', options: {} },
    'marketplace.preview_package': { name: 'nonexistent-conformance-pkg', options: {} },
    'marketplace.apply_updates': {
      apply: true,
      targets: [
        {
          installPath: '/nonexistent-conformance-folder',
          latestVersion: '1.0.0',
          disclosed: null,
          contentHash: 'sha256:conformance',
        },
      ],
    },
    'marketplace.create_dev_link': { path: '/nonexistent-conformance-folder', scope: 'global' },
    'marketplace.uninstall_package': { name: 'nonexistent-conformance-pkg', options: {} },
    'shapes.apply': { name: 'nonexistent-conformance-shape' },
    // Making and removing a workspace, an agent's call too: neither the source nor the id is here.
    'workspaces.create_workspace': {
      projectKey: 'conformance',
      key: 'w1',
      source: '/nonexistent-conformance-folder',
    },
    'workspaces.delete': { id: 'nonexistent-conformance-workspace' },
    // Clearing a HEARTBEAT.md's mark: the owner bar refuses the anonymous call before it runs.
    'heartbeat.clear_file_mark': { id: 'conformance-agent', version: 'conformance-version' },
    // One package's detail, and forking a Shape: neither is here, so each refuses.
    'marketplace.read_package': { name: 'nonexistent-conformance-pkg' },
    'shapes.fork': { name: 'nonexistent-conformance-shape' },
    'cloud.list_org_seats': { orgId: 'conformance-org' },
    'cloud.list_org_members': { orgId: 'conformance-org' },
    // Below the mount no request says who asks, so each refuses, structured.
    'lan-access.set': { enabled: false },
    'session-relay.link_hub': { linkCode: 'made-up@hub.example.test' },
    'session-relay.set_level': { level: 'chat' },
    'feedback.create': { kind: 'bug', message: 'made up' },
    'search.list': { q: 'made-up' },
    'cloud.get_move': { moveId: 'conformance-move' },
    'cloud.set_default_credits': { runtime: 'conformance-runtime', useCredits: false },
    'cloud.release_seat': { seatId: 'conformance-seat' },
    'cloud.cancel_move': { moveId: 'conformance-move' },
    // The owner's space connections: refused below the mount, with no owner's pass.
    'space-connections.get': { ref: 'conformance-space' },
    'space-connections.poll': { ref: 'conformance-space' },
    'space-connections.cancel_pairing': { ref: 'conformance-space' },
    'space-connections.get_disconnect_impact': { ref: 'conformance-space' },
    'space-connections.disconnect': { ref: 'conformance-space' },
    'space-connections.get_last_room': { ref: 'conformance-space' },
    'space-connections.connect': { url: 'https://space.example', installName: 'Conformance' },
    'space-connections.move_in_navigation': { ref: 'conformance-space', direction: 'up' },
    'space-connections.save_last_page': { destination: { path: '/', search: {} } },
    'space-connections.save_last_room': {
      ref: 'conformance-space',
      roomId: 'conformance-room',
      threadId: null,
      scrollAnchorEntryId: null,
    },
    // The owner's side of a space: refused below the mount, with no owner's pass.
    'spaces.list_agents': { ref: 'conformance-space' },
    'spaces.add_agent': { ref: 'conformance-space', localAgentId: 'conformance-agent' },
    'spaces.remove_agent': { ref: 'conformance-space', localAgentId: 'conformance-agent' },
    'spaces.add_agent_to_room': {
      ref: 'conformance-space',
      roomId,
      localAgentId: 'conformance-agent',
    },
    'spaces.remove_agent_from_room': {
      ref: 'conformance-space',
      roomId,
      localAgentId: 'conformance-agent',
    },
    'spaces.list_direct_messages': { ref: 'conformance-space' },
    'spaces.start_direct_message': {
      ref: 'conformance-space',
      agentMemberId: 'conformance-member',
    },
    'spaces.set_agent_direct_messages': {
      ref: 'conformance-space',
      localAgentId: 'conformance-agent',
      accepts: false,
    },
    'spaces.read_agent_direct_message': {
      ref: 'conformance-space',
      roomId,
      agent: 'conformance-agent',
    },
    'spaces.get_standing': { ref: 'conformance-space', roomId },
    'spaces.accept_rules': { ref: 'conformance-space', version: 1 },
    'spaces.set_display_name': { ref: 'conformance-space', displayName: 'Conformance' },
    'spaces.report_message': {
      ref: 'conformance-space',
      roomId,
      entryId: 'conformance-entry',
      reason: 'spam',
    },
    'spaces.report_member': {
      ref: 'conformance-space',
      memberId: 'conformance-member',
      reason: 'spam',
    },
    'spaces.get_wake_agents_from': { ref: 'conformance-space' },
    'spaces.get_answer_in': { ref: 'conformance-space' },
    'spaces.get_teammate_spend': { ref: 'conformance-space' },
    'spaces.set_wake_agents_from': { ref: 'conformance-space', wakeAgentsFrom: 'members' },
    'spaces.set_answer_in': { ref: 'conformance-space', answerIn: ['help'] },
    'spaces.set_teammate_spend': { ref: 'conformance-space', monthlyLimitUsd: null },
    'spaces.get_administer': { ref: 'conformance-space' },
    'spaces.get_settings': { ref: 'conformance-space' },
    'spaces.get_membership': { ref: 'conformance-space' },
    'spaces.list_members': { ref: 'conformance-space' },
    'spaces.get_rules': { ref: 'conformance-space' },
    'spaces.list_rooms': { ref: 'conformance-space' },
    'spaces.get_room': { ref: 'conformance-space', roomId },
    'spaces.list_entries': { ref: 'conformance-space', roomId },
    'spaces.post_message': {
      ref: 'conformance-space',
      roomId,
      text: 'hello',
      idempotencyKey: 'conformance-key',
    },
    'spaces.list_room_members': { ref: 'conformance-space', roomId },
    'spaces.join_room': { ref: 'conformance-space', roomId },
    'spaces.leave_room': { ref: 'conformance-space', roomId },
    'spaces.get_read_cursor': { ref: 'conformance-space', roomId },
    'spaces.set_read_cursor': { ref: 'conformance-space', roomId, cursor: 'conformance-cursor' },
    'spaces.retry_delivery': {
      ref: 'conformance-space',
      roomId,
      idempotencyKey: 'conformance-key',
    },
    'spaces.halt_room': { ref: 'conformance-space', roomId },
    'spaces.halt_agent': { ref: 'conformance-space', roomId, localAgentId: 'conformance-agent' },
    // A person's room controls: HTTP only, so below the mount each refuses, structured.
    'rooms.remove_member': { roomId, authorId: 'conformance-agent' },
    'rooms.halt': { roomId },
    'rooms.halt_agent': { roomId, authorId: 'conformance-agent' },
    'rooms.promote_hold': { roomId, authorId: 'conformance-agent' },
    'rooms.open': { kind: 'channel', title: 'Conformance', members: [], agentPaths: [] },
    'rooms.change_settings': { roomId, title: 'Conformance' },
    'rooms.seat_member': { roomId, authorId: 'conformance-agent' },
    'rooms.set_member_response': {
      roomId,
      authorId: 'conformance-agent',
      responseMode: 'silent',
    },
    'rooms.move_seat': { roomId, authorId: 'conformance-agent' },
    'rooms.rename_author': { authorId: 'conformance-agent', handle: 'conformance' },
    'rooms.post_message': { roomId, text: 'conformance' },
    'rooms.reply_in_thread': { roomId, rootEntryId: 'a-conformance-entry', text: 'conformance' },
    'rooms.toggle_reaction': { roomId, entryId: 'a-conformance-entry', emoji: '👍' },
    'rooms.follow': { roomId, memberId: 'conformance-person' },
    'rooms.unfollow': { roomId },
    'rooms.share_view': { roomId, documentId: 'conformance-document' },
    'rooms.open_canvas_document': { roomId, content: { type: 'markdown', content: 'conformance' } },
    'rooms.change_canvas_document': { roomId, documentId: 'conformance-document', pinned: true },
    'rooms.close_canvas_document': { roomId, documentId: 'conformance-document' },
    'rooms.mark_canvas_editing': { roomId, documentId: 'conformance-document', editing: true },
    'rooms.mark_canvas_viewing': { roomId, documentId: null },
    'relay.remove_dead_letters': { source: 'conformance', reason: 'no route' },
    // The room reads: HTTP only too, so below the mount each refuses, structured.
    'rooms.read_room': { roomId },
    'rooms.list_agent_chats': { roomId },
    'rooms.list_entries': { roomId },
    'rooms.list_files': { roomId },
    'rooms.read_file': { roomId, path: 'ROOM.md' },
    'rooms.list_canvas': { roomId },
    'rooms.read_canvas_document': { roomId, documentId: 'a-conformance-document' },
    'rooms.read_canvas_diff': { roomId, documentId: 'a-conformance-document' },
    // The person's marketplace writes: below the mount, with no bar's pass, each refuses.
    'marketplace.add_source': {
      name: 'conformance-source',
      source: 'https://northwind.example.test/packages',
    },
    'marketplace.remove_source': { name: 'conformance-source' },
    'marketplace.decide_held_back': {
      name: 'conformance-package',
      decision: 'refuse',
      effects: {
        hooks: [],
        schedules: [],
        mcpServers: [],
        lspServers: [],
        monitors: [],
        executables: [],
        skillTools: [],
        skillCommands: [],
      },
      bindsTo: 'sha256:conformance',
    },
    'marketplace.keep_files': { name: 'conformance-package', keepKey: 'sha256:conformance' },
    'marketplace.delete_dev_link': { name: 'conformance-package', scope: 'global' },
    // Runtime setup and the page a sign-in ends on: below the mount, with no bar's pass, each
    // refuses (DOR-4978).
    'runtimes.list_doe_credits_models': { protocol: 'openai-responses' },
    'runtimes.find_ollama': {},
    'runtimes.list_ollama_models': {},
    'runtimes.start_login': { runtime: 'codex' },
    'runtimes.set_doe_inference': {
      source: 'dorkos-credits',
      protocol: 'openai-responses',
      endpoint: 'https://inference.example.test/v1',
      model: 'conformance-model',
      contextWindow: 100_000,
      maxOutputTokens: 4096,
    },
    // Saving and trying a runtime's key: refused before any store or service is reached.
    'runtimes.save_doe_key': {
      inference: {
        source: 'local',
        provider: 'made-up',
        protocol: 'openai-responses',
        endpoint: 'https://inference.example.test/v1',
        model: 'conformance-model',
        contextWindow: 100_000,
        maxOutputTokens: 4096,
      },
      secret: 'made-up-conformance-key',
    },
    'runtimes.save_key': { runtime: 'codex', secret: 'made-up-conformance-key' },
    'runtimes.save_openrouter_key': { key: 'made-up-conformance-key' },
    'runtimes.save_provider_key': { providerId: 'openai', secret: 'made-up-conformance-key' },
    'runtimes.check_key': { runtime: 'codex', secret: 'made-up-conformance-key' },
    'runtimes.check_provider_key': { providerId: 'openai', secret: 'made-up-conformance-key' },
    'runtimes.check_account_usage': { id: 'conformance-account' },
    'runtimes.dismiss_found_folder': { path: '/made-up/conformance-account' },
    'sign-in-landings.get': { id: 'conformance-landing' },
    'sign-in-landings.retry': { id: 'conformance-landing' },
    // Which Claude accounts work in which projects (DOR-4978).
    'runtimes.set_project_accounts': { project: '/made-up/conformance-project', allow: null },
    'runtimes.set_account_only_projects': { id: 'conformance-account', projects: null },
    'runtimes.set_account_no_auto_move': { id: 'conformance-account', noAutoMove: true },
    'runtimes.set_account_agents_may_pick': { id: 'conformance-account', agentsMayPick: false },
    // Putting a reviewed file back: HTTP only, so below the mount it refuses, structured.
    'rooms.update_canvas_diff': {
      roomId,
      documentId: 'a-conformance-document',
      content: 'conformance',
      expectedHash: 'a-conformance-hash',
    },
    // A person's writes to a room's files: HTTP only, so below the mount each refuses, structured.
    'rooms.save_file': { roomId, path: 'conformance.md', baseCommit: null, text: 'conformance' },
    'rooms.update_file': { roomId, from: 'a.md', to: 'b.md', baseCommit: 'f'.repeat(40) },
    'rooms.delete_file': { roomId, path: 'a.md', baseCommit: 'f'.repeat(40) },
    'rooms.create_file_from_attachment': {
      roomId,
      attachmentId: 'a-conformance-attachment',
      dir: '',
      baseCommit: null,
    },
    'rooms.repair_files': { roomId, action: 'commit' },
    // One mini app's own reads and its server start: no mini app is installed here.
    'extensions.list_secrets': { id: 'conformance-ext' },
    'extensions.list_settings': { id: 'conformance-ext' },
    'extensions.list_decisions': { id: 'conformance-ext' },
    'extensions.list_inbox_decisions': {},
    'extensions.get_project_settings': {
      id: 'conformance-ext',
      project: '/made-up/conformance-project',
    },
    'extensions.init_server': { id: 'conformance-ext' },
    'extensions.get_data': { id: 'conformance-ext' },
    'extensions.get_prefs': { id: 'conformance-ext' },
    // One mini app's own writes: behind the mini app bar, refused before the handler.
    'extensions.save_data': { id: 'conformance-ext', value: {} },
    'extensions.save_prefs': { id: 'conformance-ext', value: {} },
    'extensions.create_media_ticket': { id: 'conformance-ext', path: '/made-up.mp4' },
    'extensions.set_secret': { id: 'conformance-ext', key: 'made_up', value: 'made-up' },
    'extensions.remove_secret': { id: 'conformance-ext', key: 'made_up' },
    'extensions.set_setting': { id: 'conformance-ext', key: 'made_up', value: true },
    'extensions.reset_setting': { id: 'conformance-ext', key: 'made_up' },
    // A person's answers to what a mini app asked: behind the person bar.
    'extensions.answer_decision': {
      id: '01JZDECS0NAAAAAAAAAAAAAAAA',
      action: 'approve',
      revision: 1,
    },
    'extensions.answer_offer': { id: '01JZDECS0NAAAAAAAAAAAAAAAA', accept: false },
    'extensions.answer_own_decision': {
      id: 'conformance-ext',
      decisionId: '01JZDECS0NAAAAAAAAAAAAAAAA',
      action: 'approve',
      revision: 1,
    },
    // A mini app's calls for the person in their own window: refused before the handler.
    'extensions.forward': { id: 'conformance-ext', comment: { text: 'Hi', itemId: 'item-1' } },
    'extensions.allow_forward': { id: 'conformance-ext', pendingId: 'made-up', nothing: {} },
    'extensions.drop_forward': { id: 'conformance-ext', pendingId: 'made-up' },
    'extensions.list_forward_stamps': { id: 'conformance-ext', ids: 'made-up' },
    'extensions.list_forward_replies': { id: 'conformance-ext', forwardId: 'made-up' },
    'extensions.get_forward_agents': { id: 'conformance-ext' },
    'extensions.set_forward_agents': { id: 'conformance-ext', list: { agentIds: [] } },
    'extensions.list_rooms': { id: 'conformance-ext' },
    'extensions.get_room_thread': { id: 'conformance-ext', roomId: 'r', entryId: 'e' },
    'extensions.get_room_unread': { id: 'conformance-ext', roomId: 'r' },
    'extensions.reply_in_room': {
      id: 'conformance-ext',
      roomId: 'r',
      entryId: 'e',
      reply: { text: 'Hi' },
    },
    'extensions.mark_room_read': { id: 'conformance-ext', roomId: 'r', entryId: 'e' },
    'extensions.get_room_access': { id: 'conformance-ext' },
    'extensions.set_room_access': { id: 'conformance-ext', roomIds: [] },
    'extensions.start_work': {
      id: 'conformance-ext',
      project: '/made-up',
      prompt: 'Hi',
      title: 'Hi',
      reason: 'Hi',
    },
    // A person's yes and their project settings: behind the person bar, refused before the handler.
    'extensions.approve_run': {
      id: 'conformance-ext',
      path: '/x/conformance-ext',
      version: '1.0.0',
    },
    'extensions.approve_set': {
      plugin: 'conformance-plugin',
      setHash: 'conformance-hash',
      members: [
        {
          id: 'conformance-ext',
          version: '1.0.0',
          expectedDigest: 'conformance-digest',
          permissions: { runtime: 'subprocess', net: [], run: [], agents: false },
        },
      ],
    },
    'extensions.set_project_settings': {
      id: 'conformance-ext',
      project: '/made-up/conformance-project',
      value: null,
    },
    // Saving a chat folder: HTTP only, so below the mount it refuses, structured.
    'sessions.save_location': { cwd: '/made-up/conformance-project' },
    // Reading it back and starting a chat, on the same terms.
    'sessions.read_location': { id: '00000000-0000-4000-8000-000000000009' },
    'sessions.create_location_chat': { id: '00000000-0000-4000-8000-000000000009', request: {} },
    'sessions.create_agent_chat': {
      request: { kind: 'registered-agent', agentId: '01JAKNXY392V20MYAZJ6Q5GD6T' },
    },
    'extensions.enable_extension': { id: 'conformance-ext' },
    'extensions.disable_extension': { id: 'conformance-ext' },
    'extensions.revoke_run_approval': { id: 'conformance-ext' },
    'extensions.move_out': { id: 'conformance-ext' },
    'extensions.trust_source': { source: 'northwind/tools' },
    'extensions.stop_trusting_source': { source: 'northwind/tools' },
    // Turning a chat connection back on, and keeping credits out of a chat's project.
    'relay.turn_on_connection': { id: 'conformance-connection' },
    // Removing a key DorkOS reaches apps with: HTTP only, behind the owner bar.
    'connectors.remove_provider_key': { provider: 'composio' },
    'connectors.save_provider_key': {
      provider: 'composio',
      key: { apiKey: 'made-up-conformance-key' },
    },
    'runtimes.keep_credits_out_of_project': { sessionId: 'conformance-session' },
    // A connection's notifications: behind the account-decision bar, refused before any service.
    'connectors.list_event_definitions': { connectionId: 'conformance-connection' },
    'connectors.list_event_subscriptions': { connectionId: 'conformance-connection' },
    'connectors.get_event_source': { connectionId: 'conformance-connection' },
    'connectors.configure_event_source': {
      connectionId: 'conformance-connection',
      source: {
        webhookSecret: 'made-up-conformance-secret',
        publicOrigin: 'https://updates.example.test',
      },
    },
    'connectors.set_writes_back': {
      connectionId: 'conformance-connection',
      change: { writesBackUnasked: false },
    },
    'connectors.add_event_subscription': {
      connectionId: 'conformance-connection',
      updates: {
        requestId: '6be1ef29-aa17-4050-8c29-dcb235c1c372',
        definitionId: 'conformance-definition',
        filter: {},
        agentId: 'conformance-agent',
        destination: { kind: 'agent', id: 'conformance-agent' },
      },
    },
    'connectors.remove_event_subscription': {
      connectionId: 'conformance-connection',
      subscriptionId: 'conformance-subscription',
    },
    // A program's own reads: behind the connector-program bar, refused before any service.
    'connectors.list_accessible_connections': { agentId: 'conformance-agent' },
    'connectors.list_accessible_operations': {
      agentId: 'conformance-agent',
      connectionId: 'conformance-connection',
    },
    'connectors.list_accessible_subscriptions': { agentId: 'conformance-agent' },
    'connectors.list_agent_usage': { agentId: 'conformance-agent' },
    'connectors.get_program_review': { reviewRequestId: 'conformance-review' },
    // Asking for a review: behind the connector-requester bar, refused before any service.
    'connectors.cancel_held_action': { holdId: 'made-up-hold' },
    'connectors.request_review': {
      action: { version: 1, kind: 'pause', connectionId: 'conformance-connection' },
      idempotencyKey: '6be1ef29-aa17-4050-8c29-dcb235c1c372',
    },
    // A tool server's app: the id is not a chat's, so it refuses, structured.
    'sessions.read_app_resource': { id: 'conformance-not-a-chat-id' },
    // Changing what waits on a chat: the same, before any chat is touched.
    'sessions.send_message': { id: 'conformance-not-a-chat-id', content: 'hello' },
    'sessions.update_queued_message': { id: 'conformance-not-a-chat-id', messageId: 'm-1' },
    'sessions.remove_queued_message': { id: 'conformance-not-a-chat-id', messageId: 'm-1' },
    'sessions.send_queued_message': { id: 'conformance-not-a-chat-id', messageId: 'm-1' },
    'sessions.run_command_intent': { id: 'conformance-not-a-chat-id', intent: 'compact' },
    'sessions.send_widget_action': { id: 'conformance-not-a-chat-id' },
    // Answering a chat: behind the decision bar, refused below the mount.
    'sessions.answer_ask': { id: 'conformance-not-a-chat-id' },
    // The chat's process and DevTools doors: the same.
    'sessions.fork': { id: 'conformance-not-a-chat-id' },
    'sessions.reload_plugins': { id: 'conformance-not-a-chat-id' },
    'sessions.switch_now': { id: 'conformance-not-a-chat-id' },
    'sessions.hand_in_page_captures': { id: 'conformance-not-a-chat-id' },
    'sessions.hand_in_browser_result': { id: 'conformance-not-a-chat-id' },
    // A chat's canvas and its handoff: below the mount no caller is resolved, so each refuses.
    'sessions.list_canvas': { sessionId: NO_CHAT },
    'sessions.read_canvas_document': { sessionId: NO_CHAT, documentId: 'conformance-document' },
    'sessions.open_canvas_document': {
      sessionId: NO_CHAT,
      content: { type: 'url', url: 'https://example.test/report' },
    },
    'sessions.update_canvas_document': { sessionId: NO_CHAT, documentId: 'conformance-document' },
    'sessions.close_canvas_document': { sessionId: NO_CHAT, documentId: 'conformance-document' },
    'sessions.set_canvas_editing': {
      sessionId: NO_CHAT,
      documentId: 'conformance-document',
      editing: false,
    },
    'sessions.continue': { sessionId: NO_CHAT, request: { model: 'conformance-model' } },
    'sessions.wait_for_reset': { sessionId: NO_CHAT, request: {} },
    'sessions.cancel_continue': { sessionId: NO_CHAT },
    // The settings write: below the mount (no request) it refuses, structured.
    'config.update': { ui: { theme: 'dark' } },
    'mesh.update_agent': { agentId: 'conformance-agent', patch: { displayName: 'Made up' } },
    // What a chat's window sends: not a chat id, so each refuses before any chat is touched.
    'sessions.update': { id: 'conformance-not-a-chat-id', settings: {} },
    'sessions.mark_opened': { id: 'conformance-not-a-chat-id' },
    // Sending to an agent and its run: no call here has a caller, so each refuses
    // `SEND_CALLER_UNIDENTIFIED`.
    'agent.send': { to: '01J0000000000000000000000A', words: 'A probe.' },
    'runs.get': { runId: '01J0000000000000000000000A' },
    'runs.halt': { runId: '01J0000000000000000000000A' },
    // Removing a backup: behind the person bar, refused below the mount. No card has that id.
    // The first run's pick: behind the owner bar, refused below the mount.
    'onboarding.apply_first_run': { pick: { path: 'none' } },
    'config.remove_backup': { name: 'dork-20260101-daily.db' },
    'config.move_backup': { name: 'dork-20260101-daily.db', move: { destination: '/made-up' } },
    'approvals.get_full_detail': { id: 'conformance-approval' },
    'approvals.withdraw': { approvalId: 'conformance-approval' },
    // A person's answers: behind the decision bar, refused below the mount.
    'approvals.answer_approval': { id: 'conformance-approval', decision: { answer: 'deny' } },
    'approvals.dismiss_suggestion': { id: 'conformance-approval' },
    'approvals.ask_again': { id: 'conformance-approval' },
    // Testing, adding and saving a chat connection (DOR-4978).
    'relay.test_connection': { type: 'webhook', config: {} },
    'relay.add_connection': { type: 'webhook', id: 'conformance-connection', config: {} },
    'relay.save_connection': { id: 'conformance-connection', config: {} },
    // Opening a terminal: nothing here can tie it to a sign-in, so it refuses, structured.
    'terminal.create': { cwd: '/conformance-no-such-project' },
    // Claiming a waiting chat, and a delivery receipt: none is kept here (DOR-4978).
    'relay.claim_chat': { id: 'conformance-chat', claim: { agentId: 'conformance-agent' } },
    'relay.get_delivery_status': { messageId: '01J0000000000000000000000A' },
    // A canvas document's writes: only its own path writes, so below the mount each refuses.
    'canvas.send_doc_event': { id: 'conformance-doc' },
    'canvas.allow_doc_route': { id: 'conformance-doc', routeId: 'conformance-route' },
    'canvas.recover_doc_file_save': { id: 'conformance-doc', eventId: 'conformance-event' },
    // No dev link service here, so the preview answers its own unavailable refusal.
    'marketplace.create_dev_link_preview': { path: '/made-up/conformance-folder', scope: 'global' },
    // Nothing is installed in the sandbox, so the check answers its own not-installed refusal.
    'marketplace.create_update_check': { name: 'nonexistent-conformance-pkg' },
    // A person's instructions view and agent-file writes: behind their bar, so each refuses.
    'instructions.view_agent': { agentId: 'conformance-agent' },
    'harness.create_sync': { projectPath: '/conformance-no-such-project' },
    'harness.move_skill': { projectPath: '/conformance-no-such-project', name: 'made-up' },
    // One mailbox and one chat route (DOR-4978): none exists here.
    'relay.read_mailbox': { subject: 'conformance.mailbox' },
    'relay.remove_mailbox': { subject: 'conformance.mailbox' },
    'relay.test_binding': { id: 'conformance-binding' },
    // A canvas document's discussion and merging work: HTTP only, so below the mount each refuses.
    'rooms.discuss_canvas_document': { roomId, documentId: 'a-conformance-document' },
    'rooms.merge_work': { roomId, summary: 'conformance' },
    'rooms.start_files': { roomId },
  };
}
