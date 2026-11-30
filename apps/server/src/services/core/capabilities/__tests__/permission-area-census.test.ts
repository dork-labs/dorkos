/**
 * The permission-area census (spec `agent-permissions` D2): every action an
 * agent can reach — every registry capability, every hand-registered MCP tool —
 * either declares the area a person switches it with, or says in writing why it
 * has none.
 *
 * Walks the WHOLE docs registry (every domain, composed unconditionally) and the
 * hand-registered tool table, so an action added anywhere is counted the day it
 * lands. Every area's membership is pinned by name: an action that silently
 * lost its area would move from "what the person set for that area" to
 * "reachable by every agent", and nothing else would notice.
 *
 * Flag-gated domains are counted too: the census turns their flags on, so a tool hidden behind
 * one cannot land without an area and ship that way when the flag flips (DOR-3953).
 */
import { gateViewOf } from '../declarations/gate-action.js';
import { afterAll, describe, it, expect } from 'vitest';
import { env } from '../../../../env.js';
import { PERMISSION_AREA_IDS, isFloorArea } from '@dorkos/shared/permissions';

import { composeCapabilityRegistryForDocs } from '../../self-description/dorkos-registry.js';
import { MCP_TOOL_TIERS, type McpToolTier } from '../../mcp-tool-tiers.js';
import { serializeCapability } from '../registry.js';

/** One action as the census reads it, from either source. */
interface CensusEntry {
  id: string;
  tier: string;
  area: string | null;
  areaNote?: string;
  approvalDisplayFields?: readonly string[];
}

/** Every agent-reachable action, from both sources. */
function everyAction(): CensusEntry[] {
  const registry = composeCapabilityRegistryForDocs();
  const capabilities: CensusEntry[] = registry.capabilities.map((cap) => ({
    id: gateViewOf(cap).id,
    tier: cap.tier,
    area: cap.area,
    ...(cap.areaNote !== undefined ? { areaNote: cap.areaNote } : {}),
    ...(cap.approvalDisplayFields ? { approvalDisplayFields: cap.approvalDisplayFields } : {}),
  }));
  const tools: CensusEntry[] = Object.entries(MCP_TOOL_TIERS as Record<string, McpToolTier>).map(
    ([id, tool]) => ({
      id,
      tier: tool.tier,
      area: tool.area,
      ...(tool.areaNote !== undefined ? { areaNote: tool.areaNote } : {}),
      ...(tool.approvalDisplayFields ? { approvalDisplayFields: tool.approvalDisplayFields } : {}),
    })
  );
  return [...capabilities, ...tools];
}

/**
 * Every area's members, by id, as spec `agent-permissions` D2 assigns them.
 * Reach & secrets has no static member on purpose: it is reached by input, when
 * a config patch touches a setting like the tunnel (asserted separately below).
 */
const EXPECTED_MEMBERS: Record<string, readonly string[]> = {
  rooms: [
    'rooms.add_members',
    'rooms.archive',
    'rooms.create',
    'rooms.leave',
    'rooms.merge',
    'rooms.remove_members',
    'rooms.reseat',
    'rooms.set_up_files',
    'rooms.update',
  ],
  tasks: [
    'tasks_create',
    'tasks_delete',
    'tasks_get_run_history',
    'tasks_list',
    'tasks_update',
    // The app's task and run reads, on their REST paths (DOR-4978).
    'tasks.view_list',
    'tasks.view_runs',
    'tasks.view_run',
  ],
  agents: [
    'create_agent',
    'mesh_deny',
    'mesh_discover',
    'mesh_inspect',
    'mesh_list',
    'mesh_query_topology',
    'mesh_register',
    'mesh_status',
    'mesh_unregister',
    'operator.sidebar_add_to_group',
    'operator.sidebar_remove_from_group',
    'operator.update_agent',
    'operator.update_agent_config',
    'operator.update_agent_execution',
    'session_start',
    'work-queue.add',
    'work-queue.configure',
    'work-queue.read_agent',
    'work-queue.reorder',
    'work-queue.requeue',
    'work-queue.remove',
  ],
  // One action, an agent summarizing its own conversation (DOR-2732).
  own_chat: ['session.compact'],
  // An agent's to-do promises (DOR-3936), and the flag-gated to-dos that start another agent's
  // turn (DOR-3953); before, each had no area.
  todos: [
    'todo_promises.add',
    'todo_promises.list',
    'todo_promises.update',
    'todos.add',
    'todos.list',
    'todos.update',
    // The app's reads, on their REST paths (DOR-4978).
    'todos.view_promises',
    'todos.view_list',
    'todos.view_card',
  ],
  // Chats messaging chats (spec `spin-off-chats`); the relay send, inbox and
  // endpoint tools retired for them.
  messages: [
    'chat.read',
    'chat.send',
    'chat.stop',
    'chat.view_received_message',
    'relay_get_metrics',
    'relay_get_trace',
    'relay_list_endpoints',
    'relay_notify_user',
  ],
  connections: [
    'binding_create',
    'binding_delete',
    'binding_list',
    'binding_list_sessions',
    'relay_disable_adapter',
    'relay_enable_adapter',
    'relay_list_adapters',
    'relay_reload_adapters',
  ],
  packages: [
    'create_extension',
    'marketplace.create_package',
    'marketplace.install',
    'marketplace.uninstall',
    'marketplace.update',
    'mcp.add',
    'mcp.disable',
    'mcp.enable',
    'mcp.import',
    'mcp.remove',
    'mcp.set_client',
    'mcp.signin',
    'mcp.test',
    'mcp.update',
    'reload_extensions',
    'test_extension',
  ],
  // Extension tools (DOR-2685) have no static member on purpose: every action
  // in this area is contributed to the live registry by a running extension,
  // and the docs registry composes no extension.
  extensions: [],
  settings: ['operator.config_patch'],
  safety: ['operator.update_agent_boundaries'],
  permissions: [
    'connectors.approve_request',
    'connectors.narrow_agent_access',
    'connectors.undo_access_change',
    'permissions.change',
  ],
  reach: [],
};

/** Flag-gated domains on, before `everyAction()` composes the registry at collection time. */
const flags = env as { DORKOS_TODOS_ENABLED: boolean };
const AMBIENT_TODOS = flags.DORKOS_TODOS_ENABLED;
flags.DORKOS_TODOS_ENABLED = true;

describe('permission-area census', () => {
  const actions = everyAction();

  afterAll(() => {
    flags.DORKOS_TODOS_ENABLED = AMBIENT_TODOS;
  });

  it('counts a real population, so the rows below are not vacuous', () => {
    expect(actions.length).toBeGreaterThan(100);
  });

  it('gives every action an area, or a written reason it has none', () => {
    const unexplained = actions
      .filter((a) => a.area === null && (!a.areaNote || a.areaNote.trim() === ''))
      .map((a) => a.id);
    expect(unexplained).toEqual([]);
  });

  it('counts the flag-gated to-do tools', () => {
    const ids = actions.map((a) => a.id);
    expect(ids).toEqual(expect.arrayContaining(['todos.add', 'todos.list', 'todos.update']));
  });

  /**
   * A person's own to-do doors (`http.audience: 'person'`): no agent can call them, so no
   * agent's To-dos setting is theirs to decide (DOR-4978).
   */
  const PERSON_ONLY_DOORS = new Set([
    'todos.add_promise_for_agent',
    'todos.add_as_person',
    'todos.change_as_person',
    'todos.change_promise',
    'todos.confirm_promise',
  ]);

  it('puts every to-do tool in the To-dos area, so a new one cannot land outside it', () => {
    const outside = actions
      .filter((a) => /^todo/.test(a.id) && a.area !== 'todos' && !PERSON_ONLY_DOORS.has(a.id))
      .map((a) => `${a.id} -> ${a.area}`);
    expect(outside).toEqual([]);
  });

  it('names only known areas', () => {
    const unknown = actions
      .filter(
        (a) => a.area !== null && !(PERMISSION_AREA_IDS as readonly string[]).includes(a.area)
      )
      .map((a) => `${a.id} -> ${a.area}`);
    expect(unknown).toEqual([]);
  });

  it('gives every action in a floor area card fields', () => {
    const bare = actions
      .filter((a) => a.area !== null && isFloorArea(a.area) && !a.approvalDisplayFields?.length)
      .map((a) => a.id);
    expect(bare).toEqual([]);
  });

  it('gives every non-read action with an area card fields, since Ask raises a card', () => {
    // Declared, and non-empty unless the action takes no arguments at all
    // (`relay_reload_adapters`): the tool table's own pin checks that side.
    const bare = actions
      .filter((a) => a.area !== null && a.tier !== 'observe' && !a.approvalDisplayFields)
      .map((a) => a.id);
    expect(bare).toEqual([]);
  });

  it('leaves no action on a placeholder note from an earlier phase', () => {
    const placeholders = actions
      .filter((a) => a.areaNote !== undefined && /phase/i.test(a.areaNote))
      .map((a) => `${a.id}: ${a.areaNote}`);
    expect(placeholders).toEqual([]);
  });

  it('never leaves an observe action as the only member of an area', () => {
    const byArea = new Map<string, CensusEntry[]>();
    for (const a of actions) {
      if (a.area === null) continue;
      byArea.set(a.area, [...(byArea.get(a.area) ?? []), a]);
    }
    const readOnlyAreas = [...byArea.entries()]
      .filter(([, members]) => members.every((m) => m.tier === 'observe'))
      .map(([area]) => area);
    expect(readOnlyAreas).toEqual([]);
  });

  it('puts the area on the serialized catalog entry', () => {
    const create = composeCapabilityRegistryForDocs().get('rooms.create');
    expect(create).toBeDefined();
    expect(serializeCapability(create!).area).toBe('rooms');
  });

  it('pins every area to exactly the actions the spec puts in it', () => {
    for (const area of PERMISSION_AREA_IDS) {
      const members = actions
        .filter((a) => a.area === area)
        .map((a) => a.id)
        .sort();
      expect(members, area).toEqual([...EXPECTED_MEMBERS[area]!].sort());
    }
  });

  it('gives every static area something to switch, Reach & secrets by input', () => {
    for (const area of PERMISSION_AREA_IDS) {
      if (area === 'reach') continue;
      // Extension tools are switched by what running extensions contribute
      // (DOR-2685); the docs registry composes none, so it is empty here.
      if (area === 'extensions') continue;
      expect(
        actions.some((a) => a.area === area),
        area
      ).toBe(true);
    }
    // Reach & secrets has no static member: a config patch touching the tunnel
    // is asked about there. Without this, its row would switch nothing at all.
    const configPatch = composeCapabilityRegistryForDocs().get('operator.config_patch');
    expect(configPatch?.areasForInput?.({ patch: { tunnel: { enabled: true } } })).toEqual([
      'reach',
    ]);
  });
});
