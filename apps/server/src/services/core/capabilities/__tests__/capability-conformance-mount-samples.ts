/**
 * Conformance sample inputs for the doors DOR-4978 moved onto the capability mount: the agent
 * computer's desktop action, the DorkOS account's organization and move doors, and a person's
 * room controls. Kept beside `capability-conformance-samples.ts`, which spreads them in.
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
};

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
    // One desktop action: no agent computer is mounted here, so it answers unavailable.
    'computers.send_input': {
      kind: 'pointer',
      action: 'move',
      x: 1,
      y: 1,
      leaseId: 'conformance-lease',
      generation: 1,
    },
    'cloud.list_org_seats': { orgId: 'conformance-org' },
    'cloud.list_org_members': { orgId: 'conformance-org' },
    'cloud.get_move': { moveId: 'conformance-move' },
    'cloud.release_seat': { seatId: 'conformance-seat' },
    'cloud.cancel_move': { moveId: 'conformance-move' },
    // A person's room controls: HTTP only, so below the mount each refuses, structured.
    'rooms.remove_member': { roomId, authorId: 'conformance-agent' },
    'rooms.halt': { roomId },
    'rooms.halt_agent': { roomId, authorId: 'conformance-agent' },
    'rooms.promote_hold': { roomId, authorId: 'conformance-agent' },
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
    // Turning a chat connection back on, and keeping credits out of a chat's project.
    'relay.turn_on_connection': { id: 'conformance-connection' },
    'runtimes.keep_credits_out_of_project': { sessionId: 'conformance-session' },
    // A connection's notifications: behind the account-decision bar, refused before any service.
    'connectors.list_event_definitions': { connectionId: 'conformance-connection' },
    'connectors.list_event_subscriptions': { connectionId: 'conformance-connection' },
    'connectors.get_event_source': { connectionId: 'conformance-connection' },
    'connectors.remove_event_subscription': {
      connectionId: 'conformance-connection',
      subscriptionId: 'conformance-subscription',
    },
    // The settings write: below the mount (no request) it refuses, structured.
    'config.update': { ui: { theme: 'dark' } },
    // Testing, adding and saving a chat connection (DOR-4978).
    'relay.test_connection': { type: 'webhook', config: {} },
    'relay.add_connection': { type: 'webhook', id: 'conformance-connection', config: {} },
    'relay.save_connection': { id: 'conformance-connection', config: {} },
  };
}
