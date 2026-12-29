/**
 * The table of what only the hub may do on an agent computer (DOR-2940),
 * checked against every action that exists: each registry capability and
 * each hand-registered MCP tool. Then the two gates that run actions are
 * asked for real, so the table cannot be right while its wiring is gone.
 *
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Role = 'computer' | 'hub' | 'agent-computer';
const role = vi.hoisted(() => ({ value: 'agent-computer' as Role }));
vi.mock('../../../../lib/server-role.js', () => ({ currentServerRole: () => role.value }));
vi.mock('../../../../env.js', () => ({ env: { DORKOS_PORT: 4242, MCP_API_KEY: undefined } }));
vi.mock('../../../../lib/logger.js', () => ({
  logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
  logError: (err: unknown) => ({ err }),
}));

const { HUB_OWNED_ACTIONS, agentComputerActionRefusal } = await import('../hub-owned.js');
const { HUB_ACCOUNT_READS } = await import('@dorkos/shared/hub-owned-actions');
const { composeCapabilityRegistryForDocs } =
  await import('../../self-description/dorkos-registry.js');
const { CapabilityGateRefusal } = await import('../../capabilities/tier-enforcement.js');
const { gateViewOf } = await import('../../capabilities/declarations/gate-action.js');
const { composeRegistry } = await import('../../capabilities/registry.js');
const { relaySettingsAgentToolsDomain } =
  await import('../../../relay/agent-tools/relay-settings-capabilities.js');

/** Relay's connection and dead letter writes, each with input its schema takes. */
const RELAY_WRITES: [string, Record<string, unknown>][] = [
  ['relay.test_connection', { type: 'webhook', config: {} }],
  ['relay.add_connection', { type: 'webhook', id: 'c-1', config: {} }],
  ['relay.save_connection', { id: 'c-1', config: {} }],
  ['relay.confirm_connection_settings', { id: 'c-1', fingerprint: 'fp' }],
  ['relay.unconfirm_connection_settings', { id: 'c-1' }],
  ['relay.turn_on_connection', { id: 'c-1' }],
  ['relay.turn_off_connection', { id: 'c-1' }],
  ['relay.reload_connections', {}],
  ['relay.remove_connection', { id: 'c-1' }],
  ['relay.remove_dead_letters', { source: 'made.up', reason: 'made up' }],
  ['relay.claim_chat', { id: 'chat-1', claim: { agentId: 'agent-1' } }],
  ['relay.remove_mailbox', { subject: 'made.up' }],
  ['relay.test_binding', { id: 'b-1' }],
];

/** Every action that exists: the registry's capabilities (every DorkOS tool is one, C9b). */
function everyAction() {
  // By the id the gate decides each as: a moved tool keeps its old name (C9a).
  return composeCapabilityRegistryForDocs().capabilities.map((c) => ({
    id: gateViewOf(c).id,
    title: c.title,
    tier: c.tier,
  }));
}

type HomeOwnedRow = [id: string, input: Record<string, unknown>, what: string];

/** One mini app's own writes, and a person's answers to what it asked. */
const MINI_APP_WRITES: HomeOwnedRow[] = [
  ['extensions.save_data', { id: 'made-up', value: {} }, 'extensions'],
  ['extensions.save_prefs', { id: 'made-up', value: {} }, 'extensions'],
  ['extensions.create_media_ticket', { id: 'made-up', path: '/a.mp4' }, 'extensions'],
  ['extensions.set_secret', { id: 'made-up', key: 'k', value: 'made-up' }, 'extensions'],
  ['extensions.remove_secret', { id: 'made-up', key: 'k' }, 'extensions'],
  ['extensions.set_setting', { id: 'made-up', key: 'k', value: true }, 'extensions'],
  ['extensions.reset_setting', { id: 'made-up', key: 'k' }, 'extensions'],
  ['extensions.answer_decision', { id: 'd-1', action: 'approve', revision: 1 }, 'extensions'],
  ['extensions.answer_offer', { id: 'd-1', accept: false }, 'extensions'],
  [
    'extensions.forward',
    { id: 'made-up', comment: { text: 'Hi', itemId: 'item-1' } },
    'extensions',
  ],
  ['extensions.allow_forward', { id: 'made-up', pendingId: 'made-up', nothing: {} }, 'extensions'],
  ['extensions.drop_forward', { id: 'made-up', pendingId: 'made-up' }, 'extensions'],
  ['extensions.set_forward_agents', { id: 'made-up', list: { agentIds: [] } }, 'extensions'],
  [
    'extensions.reply_in_room',
    { id: 'made-up', roomId: 'r', entryId: 'e', reply: { text: 'Hi' } },
    'extensions',
  ],
  ['extensions.mark_room_read', { id: 'made-up', roomId: 'r', entryId: 'e' }, 'extensions'],
  ['extensions.set_room_access', { id: 'made-up', roomIds: [] }, 'extensions'],
  [
    'extensions.start_work',
    { id: 'made-up', project: '/made-up', prompt: 'Hi', title: 'Hi', reason: 'Hi' },
    'extensions',
  ],
  [
    'extensions.answer_own_decision',
    { id: 'made-up', decisionId: 'd-1', action: 'approve', revision: 1 },
    'extensions',
  ],
];

/** What the home keeps to itself, by the action's own id: id, input, what it changes. */
const HOME_OWNED: HomeOwnedRow[] = [
  ['diff.revert', { cwd: '/made-up', path: 'a.ts', sessionId: 'made-up-chat' }, 'reviewed edits'],
  ['relay.add_mailbox', { subject: 'made-up.mailbox' }, 'connections'],
  ['admin.restart', {}, 'restarts'],
  ['config.set_default_agent', { value: 'scout' }, 'settings'],
  [
    'templates.create',
    {
      id: 'made-up',
      name: 'Made up',
      description: 'A made-up template.',
      source: 'example/made-up',
      category: 'custom',
      tags: [],
    },
    'agent templates',
  ],
  ['templates.delete', { id: 'made-up' }, 'agent templates'],
  ['shapes.fork', { name: 'made-up-shape' }, 'Shapes'],
  ['runs.clear_turn_usage', {}, 'usage history'],
  ['workbench.check_frame_scripts', { kind: 'proxy', port: 5173, path: '/' }, 'previews'],
  ['remote-access.close', {}, 'remote access'],
  ['tunnel.close_tunnel', {}, 'remote access'],
  [
    'rooms.save_file',
    { roomId: 'made-up-room', path: 'a.md', baseCommit: null, text: 'made up' },
    'room files',
  ],
  [
    'rooms.update_file',
    { roomId: 'made-up-room', from: 'a.md', to: 'b.md', baseCommit: 'f'.repeat(40) },
    'room files',
  ],
  [
    'rooms.delete_file',
    { roomId: 'made-up-room', path: 'a.md', baseCommit: 'f'.repeat(40) },
    'room files',
  ],
  [
    'rooms.create_file_from_attachment',
    { roomId: 'made-up-room', attachmentId: 'a-made-up-file', dir: '', baseCommit: null },
    'room files',
  ],
  ['rooms.repair_files', { roomId: 'made-up-room', action: 'commit' }, 'room files'],
  [
    'sessions.read_app_resource',
    { id: 'made-up-chat', serverName: 'made-up', uri: 'ui://made-up' },
    'MCP servers',
  ],
  ['sessions.fork', { id: 'made-up-chat', request: {} }, 'chats'],
  ['sessions.reload_plugins', { id: 'made-up-chat' }, 'chats'],
  ['sessions.hand_in_page_captures', { id: 'made-up-chat' }, 'window reports'],
  ['sessions.hand_in_browser_result', { id: 'made-up-chat' }, 'window reports'],
  ['rooms.merge_work', { roomId: 'made-up-room', summary: 'Made up work' }, 'rooms'],
  ['rooms.start_files', { roomId: 'made-up-room' }, 'rooms'],
];

beforeEach(() => {
  role.value = 'agent-computer';
});

describe('the hub-owned table', () => {
  it('names only actions that exist', () => {
    const ids = new Set<string>(everyAction().map((action) => action.id));
    const stale = [...HUB_OWNED_ACTIONS.keys(), ...HUB_ACCOUNT_READS].filter((id) => !ids.has(id));
    expect(stale).toEqual([]);
  });

  it('refuses every hub-owned and every destructive action, and nothing else', () => {
    for (const action of everyAction()) {
      const refused = agentComputerActionRefusal(action) !== null;
      const expected =
        HUB_OWNED_ACTIONS.has(action.id) ||
        HUB_ACCOUNT_READS.has(action.id) ||
        action.tier === 'destructive';
      expect(refused, action.id).toBe(expected);
    }
  });

  it('never refuses an action on another role', () => {
    for (const value of ['computer', 'hub'] as const) {
      role.value = value;
      for (const action of everyAction()) {
        expect(agentComputerActionRefusal(action), `${value} ${action.id}`).toBeNull();
      }
    }
  });

  it('covers what the hub owns: agents, schedules, extensions, packages, permissions', () => {
    for (const id of [
      'create_agent',
      'operator.update_agent',
      'mesh_register',
      'mesh_unregister',
      'mesh_deny',
      'mesh.register_agent',
      'mesh.remove_agent',
      'mesh.update_agent',
      'mesh.delete_agent_data',
      'mesh.deny_folder',
      'tasks_create',
      'create_extension',
      'reload_extensions',
      'marketplace.install',
      'marketplace.update',
      'marketplace.uninstall',
      'permissions.change',
    ]) {
      expect(HUB_OWNED_ACTIONS.has(id), id).toBe(true);
    }
  });

  it('leaves no read of the DorkOS account open', () => {
    const open = everyAction()
      .filter(({ id, tier }) => id.startsWith('cloud.') && tier === 'observe')
      .filter((action) => agentComputerActionRefusal(action) === null);
    expect(open).toEqual([]);
  });

  it('is never approvable, so an agent does not ask again', () => {
    expect(
      agentComputerActionRefusal({ id: 'tasks_delete', title: 'Delete', tier: 'destructive' })
    ).toMatchObject({ status: 'denied', approvable: false });
  });
});

describe('the gates that run actions', () => {
  it('refuses a hub-owned capability in the registry, before it runs', async () => {
    const registry = composeCapabilityRegistryForDocs();
    const refusal: unknown = await registry.invoke('operator.update_agent', {}).catch((err) => err);
    expect(refusal).toBeInstanceOf(CapabilityGateRefusal);
    expect((refusal as InstanceType<typeof CapabilityGateRefusal>).decision.payload).toMatchObject({
      capabilityId: 'operator.update_agent',
      message: 'This is an agent computer. Only its hub changes its agents.',
    });
  });

  it('refuses the DorkOS account reads on every door, as the agent gate refuses their paths', async () => {
    const registry = composeCapabilityRegistryForDocs();
    for (const id of HUB_ACCOUNT_READS) {
      const refusal: unknown = await registry.invoke(id, {}).catch((err) => err);
      expect(refusal, id).toBeInstanceOf(CapabilityGateRefusal);
      expect(
        (refusal as InstanceType<typeof CapabilityGateRefusal>).decision.payload
      ).toMatchObject({
        message: 'This is an agent computer. Its DorkOS account belongs to its hub.',
      });
    }
  });

  // The tasks tools (C9a), and the chat-connection, agent directory, agent-creation, mini app
  // builder and chat route tools (C9b) moved onto
  // the registry gated by their old names: the hub still owns every write, refused by those names before any handler
  // runs, and before the check that the service runs here.
  it.each([
    ['tasks.create_task', 'tasks_create', 'schedules'],
    ['tasks.update_task', 'tasks_update', 'schedules'],
    ['tasks.delete_task', 'tasks_delete', 'schedules'],
    ['relay.enable_adapter', 'relay_enable_adapter', 'connections'],
    ['relay.disable_adapter', 'relay_disable_adapter', 'connections'],
    ['relay.reload_adapters', 'relay_reload_adapters', 'connections'],
    ['mesh.discover_agents', 'mesh_discover', 'agents'],
    ['mesh.register_folder', 'mesh_register', 'agents'],
    ['mesh.deny_path', 'mesh_deny', 'agents'],
    ['mesh.unregister_agent', 'mesh_unregister', 'agents'],
    ['agents.create_agent', 'create_agent', 'agents'],
    ['extensions.create_extension', 'create_extension', 'extensions'],
    ['extensions.reload_extensions', 'reload_extensions', 'extensions'],
    ['extensions.test_extension', 'test_extension', 'extensions'],
    ['relay.create_binding', 'binding_create', 'connections'],
    ['relay.delete_binding', 'binding_delete', 'connections'],
  ])('refuses %s as %s, before it runs', async (id, gateId, what) => {
    const registry = composeCapabilityRegistryForDocs();
    const refusal: unknown = await registry.invoke(id, {}).catch((err) => err);
    expect(refusal).toBeInstanceOf(CapabilityGateRefusal);
    expect((refusal as InstanceType<typeof CapabilityGateRefusal>).decision.payload).toMatchObject({
      status: 'denied',
      capabilityId: gateId,
      approvable: false,
      message: `This is an agent computer. Only its hub changes its ${what}.`,
    });
  });

  // The A1 train's doors (DOR-4978): the invoke route is open on an agent computer, so the
  // waiting-chats answers and the mini app rescans are named by their own ids. The code
  // AGENT_COMPUTER_HUB_OWNED is the HTTP gate's; here it is the same unapprovable refusal.
  it.each<[string, Record<string, unknown>, string]>([
    // Sending to an agent and taking back its run (DOR-5319).
    ['agent.send', { to: '01JZAGENTAAA0000000000000A', words: 'Made up.' }, 'agent messages'],
    ['runs.halt', { runId: '01JZRVNMADEVP0000000000000' }, 'runs'],
    ['relay.ignore_unclaimed_chat', { id: 'c-1' }, 'connections'],
    ['relay.block_unclaimed_chat', { id: 'c-1' }, 'connections'],
    ['relay.leave_unclaimed_chat', { id: 'c-1' }, 'connections'],
    ['extensions.rescan', {}, 'extensions'],
    ['extensions.follow_folder', { cwd: null }, 'extensions'],
    ['extensions.init_server', { id: 'conformance-ext' }, 'extensions'],
    // Changing and widening a chat route (A1 ruling R6): the hub's connections.
    ['relay.update_binding', { id: 'b-1', label: 'Renamed' }, 'connections'],
    ['relay.widen_binding', { bindingId: 'b-1', canInitiate: true }, 'connections'],
    // The Agent browser's human controls: the hub's browser, below their own bar.
    ['local-browser.create_profile', {}, 'browser'],
    ['local-browser.forget_sign_ins', {}, 'browser'],
    ['local-browser.delete_profile', {}, 'browser'],
    ['local-browser.open_window', {}, 'browser'],
    ['local-browser.select_tab', {}, 'browser'],
    ['local-browser.navigate', {}, 'browser'],
    ['local-browser.take_over', {}, 'browser'],
    ['local-browser.step_history', {}, 'browser'],
    ['local-browser.pause', {}, 'browser'],
    ['local-browser.resume', {}, 'browser'],
    ['local-browser.share_profile', {}, 'browser'],
    ['local-browser.open_sign_in_window', {}, 'browser'],
    ['local-browser.finish_sign_in', {}, 'browser'],
    ['local-browser.hand_back', {}, 'browser'],
    ['local-browser.stop_handoff', {}, 'browser'],
    ['local-browser.disconnect', {}, 'browser'],
    // Relay's connection and dead letter writes.
    ...RELAY_WRITES.map(([id, input]): [string, Record<string, unknown>, string] => [
      id,
      input,
      'connections',
    ]),
    // A person's own settings and agent files, whose paths no agent there may call (DOR-4978).
    ['tunnel.open_tunnel', {}, 'remote access'],
    ['cloud.unlink_account', {}, 'DorkOS account'],
    ['harness.create_sync', { projectPath: '/made-up' }, 'agent files'],
    ['harness.move_skill', { projectPath: '/made-up', name: 'made-up' }, 'agent files'],
    ['lan-access.set', { enabled: false }, 'network access'],
    ['session-relay.set_level', { level: 'chat' }, 'chat from the web'],
    ['session-relay.link_hub', { linkCode: 'made-up@hub.example.test' }, 'chat from the web'],
    ['feedback.create', { kind: 'bug', message: 'made up' }, 'reports to the DorkOS team'],
    // An agent on an agent computer leaves what its home owns alone.
    ...HOME_OWNED,
    ...MINI_APP_WRITES,
    // A person's own presses on a chat, which the registry runs only for a proven person.
    ['sessions.switch_now', { id: 'made-up-chat' }, 'chats'],
    ['sessions.continue', { sessionId: 'made-up-chat', request: {} }, 'chat moves'],
    ['sessions.wait_for_reset', { sessionId: 'made-up-chat', request: {} }, 'chat moves'],
    // The dev link preview and the one-package update check; their REST paths are refused in
    // `agent-writes-census.test.ts`.
    [
      'marketplace.create_dev_link_preview',
      { path: '/made-up/folder', scope: 'global' },
      'packages',
    ],
    ['marketplace.create_update_check', { name: 'made-up-package' }, 'packages'],
    ['marketplace.preview_package', { name: 'made-up-package', options: {} }, 'packages'],
  ])('refuses %s through invoke, not approvable', async (id, input, what) => {
    expect(HUB_OWNED_ACTIONS.get(id)).toBe(what);
    const registry = composeCapabilityRegistryForDocs();
    const refusal: unknown = await registry.invoke(id, input).catch((err) => err);
    expect(refusal).toBeInstanceOf(CapabilityGateRefusal);
    expect((refusal as InstanceType<typeof CapabilityGateRefusal>).decision.payload).toMatchObject({
      status: 'denied',
      capabilityId: id,
      reason: 'permission_blocked',
      approvable: false,
      message: `This is an agent computer. Only its hub changes its ${what}.`,
    });
  });

  it.each<HomeOwnedRow>([
    ...HOME_OWNED,
    ['mesh.discover_agents', { roots: ['/made-up'] }, 'agents'],
  ])('runs %s on a normal computer, for a person and an agent', async (id, input) => {
    role.value = 'computer';
    const real = composeCapabilityRegistryForDocs().get(id)!;
    const run = vi.fn(async () => ({ ran: id }));
    const registry = composeRegistry(
      [{ name: id.split('.')[0]!, capabilities: [{ ...real, invoke: run }] }],
      { logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() } as never }
    );
    const agent = { agentPath: '/projects/made-up', displayName: 'Made Up' };
    await expect(registry.invoke(id, input)).resolves.toEqual({ ran: id });
    await expect(
      registry.invoke(id, input, { identity: agent, agentIdentityPresented: true } as never)
    ).resolves.toEqual({ ran: id });
    expect(run).toHaveBeenCalledTimes(2);
  });

  // A service being off is a fact about this server, like the hub's rule, and comes after it:
  // on an agent computer with no chat-connection manager, a write is refused as the hub's.
  it('refuses a hub-owned write before saying its service is off', async () => {
    const registry = composeRegistry([relaySettingsAgentToolsDomain], {
      logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
      runningServices: () => new Set(),
    });
    const refusal: unknown = await registry
      .invoke('relay.enable_adapter', { id: 'tg' })
      .catch((err) => err);
    expect(refusal).toBeInstanceOf(CapabilityGateRefusal);
    expect((refusal as InstanceType<typeof CapabilityGateRefusal>).decision.payload).toMatchObject({
      capabilityId: 'relay_enable_adapter',
      message: 'This is an agent computer. Only its hub changes its connections.',
    });
  });
});
