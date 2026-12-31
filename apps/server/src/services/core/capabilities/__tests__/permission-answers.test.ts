/**
 * What the permission gate answers today for every action, and how that compares with the
 * permissions page. A change that moves an answer fails here and names the action, the case, and
 * the old and new answer.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

import type { PermissionActionInfo } from '../../permissions/index.js';
import { createPermissionWorld } from '../../permissions/__tests__/permission-fixtures.js';
import {
  AGENT,
  everyAnswer,
  LAYERS,
  PRESETS,
  TURNS,
  type ActionAnswers,
  type EveryAnswer,
  type Layer,
  type Turn,
} from './permission-answers-harness.js';
import { describeMoves, formatAnswers, parseAnswers } from './permission-answers-table.js';

const TABLE = path.join(import.meta.dirname, 'permission-answers.txt');

/**
 * Rows no call opens by itself: a schedule call that sets a mode, or approves a waiting schedule, is
 * decided as one of these (`services/tasks/agent-mode`, which tests them).
 */
const DECIDED_INSIDE_ANOTHER_CALL = ['tasks.approve', 'tasks.set_mode'];

let all: EveryAnswer['answers'];
/** The answers with an Allow saved, which the table holds. */
let answers: ReadonlyMap<string, ActionAnswers>;
let actions: PermissionActionInfo[];

beforeAll(async () => {
  const found = await everyAnswer();
  all = found.answers;
  answers = all.allowed;
  const unanswered = found.actions.filter((action) => !answers.has(action.id));
  expect(unanswered.map((action) => action.id).sort()).toEqual(DECIDED_INSIDE_ANOTHER_CALL);
  actions = found.actions.filter((action) => answers.has(action.id));
}, 60_000);

it('answers every action as the checked-in table says', async () => {
  const before = existsSync(TABLE) ? parseAnswers(readFileSync(TABLE, 'utf8')) : new Map();
  const moves = describeMoves(before, answers);
  const message = `${moves.length} permission answers moved:\n${moves.join('\n')}\n`;
  await expect(formatAnswers(answers), message).toMatchFileSnapshot(TABLE);
});

/** For each place, the actions with a row where an Allow saved there still leaves a stop. */
function ignoredAllows(turn: Turn): Record<string, string[]> {
  const rows = actions.filter((action) => action.area !== null).map((action) => action.id);
  return Object.fromEntries(
    LAYERS.filter((layer) => layer !== 'none').map((layer) => [
      layer,
      rows.filter((id) => /[ax]/.test(answers.get(id)![turn][layer])).sort(),
    ])
  );
}

/** The same list for the agent's own choice and for everyone's. */
const perPlace = (onAction: string[], onAreaToo: string[]) => {
  const onArea = [...onAction, ...onAreaToo].sort();
  return {
    'agent action': onAction,
    'agent area': onArea,
    'everyone action': onAction,
    'everyone area': onArea,
  };
};

describe('a saved Allow that leaves the action asking or refused', () => {
  it.each(['team, below Full', 'team, Full'] as const)('for our own turn (%s)', (turn) => {
    expect(ignoredAllows(turn)).toEqual(
      perPlace(
        ['agent.send', 'permissions.change', 'runs.halt', 'shapes.apply'],
        [
          'marketplace.link',
          'mcp.add',
          'mcp.update',
          'operator.update_agent_boundaries',
          'operator.update_agent_config',
          'operator.update_agent_execution',
          'runtimes.set_max_agent_chats',
          'work-queue.configure',
          'work-queue.read_agent',
        ]
      )
    );
  });

  it('for a turn that read outside words, below Full', () => {
    expect(ignoredAllows('outside words, below Full')).toEqual(
      perPlace(
        [
          'agent.send',
          'binding_create',
          'connectors.approve_request',
          'connectors.narrow_agent_access',
          'connectors.undo_access_change',
          'marketplace.install',
          'marketplace.link',
          'marketplace.update',
          'mcp.add',
          'mcp.disable',
          'mcp.enable',
          'mcp.import',
          'mcp.remove',
          'mcp.set_client',
          'mcp.signin',
          'mcp.update',
          'operator.config_patch',
          'operator.update_agent',
          'operator.update_agent_boundaries',
          'operator.update_agent_config',
          'operator.update_agent_execution',
          'page.list_add',
          'page.new_password',
          'page.share_link',
          'page.share_password',
          'page.unshare',
          'permissions.change',
          'rooms.add_members',
          'rooms.merge',
          'rooms.update',
          'runs.halt',
          'runtimes.set_max_agent_chats',
          'shapes.apply',
          'work-queue.configure',
          'work-queue.read_agent',
        ],
        ['marketplace.uninstall', 'mesh_unregister', 'tasks_delete']
      )
    );
  });

  it('for a turn that read outside words, at Full', () => {
    expect(ignoredAllows('outside words, Full')).toEqual(
      perPlace(
        [
          'agent.send',
          'marketplace.link',
          'operator.update_agent_boundaries',
          'operator.update_agent_config',
          'operator.update_agent_execution',
          'permissions.change',
          'rooms.add_members',
          'rooms.merge',
          'rooms.update',
          'runs.halt',
          'runtimes.set_max_agent_chats',
          'shapes.apply',
          'work-queue.configure',
          'work-queue.read_agent',
        ],
        ['mcp.add', 'mcp.update']
      )
    );
  });
});

describe('a saved Block or Ask', () => {
  /** The rows where a choice saved at some place leaves an answer other than these letters. */
  const slipsPast = (state: 'ask' | 'blocked', letters: RegExp) =>
    actions
      .filter((action) => action.area !== null)
      .filter((action) => state === 'blocked' || action.tier !== 'observe')
      .filter((action) =>
        TURNS.some((turn) =>
          LAYERS.some(
            (layer) =>
              layer !== 'none' &&
              // One agent's choice says nothing about a call that names no agent.
              !(turn === 'no agent named' && layer.startsWith('agent')) &&
              !letters.test(all[state].get(action.id)![turn][layer])
          )
        )
      )
      .map((action) => action.id)
      .sort();

  it('stops every action with a row when it is Block', () => {
    expect(slipsPast('blocked', /^[xd]+$/)).toEqual([]);
  });

  it('never lets an action with a row run when it is Ask, unless it only reads', () => {
    expect(slipsPast('ask', /^[axcd]+$/)).toEqual([]);
  });
});

/**
 * Actions an agent can call that have no row on the permissions page, by the reason. A read needs
 * no entry: with no row, it runs in every case. Add to this list only with a reason of that kind.
 */
const NO_ROW: Record<string, string[]> = {
  'an agent’s call is decided as the older action, which has its own row': [
    'marketplace.apply_updates',
    'marketplace.create_dev_link',
    'marketplace.install_package',
    'marketplace.uninstall_package',
  ],
  'talking in a room it belongs to': [
    'rooms.change_canvas_document',
    'rooms.close_canvas_document',
    'rooms.discuss_canvas_document',
    'rooms.mark_canvas_editing',
    'rooms.open_canvas_document',
    'rooms.post',
    'rooms.post_message',
    'rooms.react',
    'rooms.reply_in_thread',
    'rooms.toggle_reaction',
  ],
  'a room it is in from the start, with no other agent': ['rooms.open'],
  'an agent’s call is decided as `rooms.merge`, which has the row': ['rooms.merge_work'],
  'files for a room it belongs to': ['rooms.start_files'],
  'its own notes, claims, records and wakes': [
    'heartbeat.end_beat',
    'memory.write',
    'work-claims.claim',
    'work-claims.release',
    'work-graph.record-pr',
  ],
  'the window or browser the person shares with it': [
    'local_browser.act',
    'local_browser.ask_person',
    'rooms.apply_canvas_command',
    'ui.click',
    'ui.control',
    'ui.press',
    'ui.record_start',
    'ui.record_stop',
    'ui.screenshot',
    'ui.scroll',
    'ui.type',
  ],
  'opening a terminal here, where an agent already has a shell': ['terminal.create'],
  'the document it opened, under that document’s own grants': [
    'canvas.send_doc_event',
    'ui.approve_doc_route',
    'ui.configure_doc_channel',
    'ui.patch_canvas_state',
    'ui.revoke_doc_route',
    'ui.send_canvas_event',
  ],
  'the emergency stop and lifting it, which never ask': ['agent.pause', 'agent.resume'],
  'it only stops, closes, narrows or takes back': [
    'approvals.withdraw',
    'connectors.cancel_held_action',
    'connectors.narrow_own_access',
    'relay.turn_off_connection',
    'remote-access.close',
    'runtime-control.cancel',
    'terminal.close',
    'tunnel.close_tunnel',
  ],
  'it only asks a person, or goes on with what one started or approved': [
    'marketplace.review_held_back',
    'mcp.poll_signin',
    'permissions.request_access',
    'runtime-control.prepare',
    'runtime-control.release',
    'sign-in-landings.retry',
  ],
  'connected apps have grants of their own': [
    'connectors.execute_destructive',
    'connectors.execute_write',
  ],
  'it waits for a person to confirm': ['relay.turn_on_connection'],
  'its own rules decide, setting by setting': [
    'config.update',
    'mesh.update_agent',
    'sessions.update',
  ],
  'the chat it works in, under what its caller’s own turns may do': [
    'sessions.remove_queued_message',
    'sessions.run_command_intent',
    'sessions.send_message',
    'sessions.send_queued_message',
    'sessions.send_widget_action',
    'sessions.update_queued_message',
  ],
  'an agent can only turn it off: turning it on is the owner’s': ['lan-access.set'],
  'the commands a workspace runs have their own card': [
    'workspaces.create_workspace',
    'workspaces.delete',
  ],
  'the action itself answers only the person': [
    'canvas.allow_doc_route',
    'canvas.recover_doc_file_save',
    'feedback.create',
    'notifications.mark_all_read',
    'notifications.mark_read',
    'profile.link_identity',
    'profile.remove_photo',
    'profile.unlink_identity',
    'profile.update',
    'push.remove_subscription',
    'push.save_subscription',
    'read-cursors.advance',
    'rooms.change_settings',
    'rooms.create_file_from_attachment',
    'rooms.delete_file',
    'rooms.follow',
    'rooms.halt',
    'rooms.halt_agent',
    'rooms.mark_canvas_viewing',
    'rooms.move_seat',
    'rooms.promote_hold',
    'rooms.remove_member',
    'rooms.rename_author',
    'rooms.repair_files',
    'rooms.save_file',
    'rooms.seat_member',
    'rooms.set_member_response',
    'rooms.share_view',
    'rooms.unfollow',
    'rooms.update_canvas_diff',
    'rooms.update_file',
    'sessions.cancel_continue',
    'sessions.close_canvas_document',
    'sessions.continue',
    'sessions.create_agent_chat',
    'sessions.create_location_chat',
    'sessions.list_canvas',
    'sessions.open_canvas_document',
    'sessions.read_canvas_document',
    'sessions.save_location',
    'sessions.set_canvas_editing',
    'sessions.update_canvas_document',
    'sessions.wait_for_reset',
  ],
  'a look at this computer that changes nothing': [
    'accounts_probe',
    'marketplace.create_dev_link_preview',
    'marketplace.preview_package',
    'runtimes.check_key',
    'runtimes.check_provider_key',
    'runtimes.find_ollama',
    'runtimes.list_doe_credits_models',
    'runtimes.list_ollama_models',
    'sign-in-landings.get',
    'workbench.check_frame_scripts',
    'workbench.check_port',
    'workspaces.read_ports',
  ],
  'DorkOS’s own bookkeeping': [
    'errors.report',
    'marketplace.check_files',
    'marketplace.clear_cache',
    'marketplace.create_source_refresh',
    'marketplace.create_update_check',
    'marketplace.prune_cache',
    'relay.add_mailbox',
    'relay.remove_mailbox',
    'runs.clear_turn_usage',
    'sessions.hand_in_browser_result',
    'sessions.hand_in_page_captures',
    'sessions.report_stream_health',
  ],
  'the app’s own panels': [
    'admin.restart',
    'config.set_default_agent',
    'diff.revert',
    'extensions.follow_folder',
    'extensions.init_server',
    'extensions.save_data',
    'extensions.save_prefs',
    'extensions.create_media_ticket',
    'extensions.set_secret',
    'extensions.remove_secret',
    'extensions.set_setting',
    'extensions.reset_setting',
    'extensions.forward',
    'extensions.list_forward_stamps',
    'extensions.list_forward_replies',
    'extensions.get_forward_agents',
    'extensions.list_rooms',
    'extensions.get_room_thread',
    'extensions.get_room_unread',
    'extensions.allow_forward',
    'extensions.drop_forward',
    'extensions.set_forward_agents',
    'extensions.reply_in_room',
    'extensions.mark_room_read',
    'extensions.rescan',
    'files.copy',
    'relay.add_connection',
    'relay.block_unclaimed_chat',
    'relay.claim_chat',
    'relay.ignore_unclaimed_chat',
    'relay.leave_unclaimed_chat',
    'relay.reload_connections',
    'relay.save_connection',
    'relay.test_binding',
    'relay.test_connection',
    'sessions.fork',
    'sessions.read_app_resource',
    'sessions.reload_plugins',
    'shapes.fork',
    'templates.create',
    'templates.delete',
  ],
};

/** Every letter an action answers with, in every case. */
const lettersOf = (id: string) =>
  new Set(
    Object.values(answers.get(id)!)
      .flatMap((layers) => Object.values(layers).join(''))
      .join('')
  );

/** An action another kind of caller opens, never an agent. */
const isOtherDoor = (id: string) => answers.get(id)!['team, below Full'].none.startsWith('d');

/** What the page shows for our agent, each action's state in the preset order, by layer. */
async function pageAnswers(): Promise<Map<string, Record<Layer, string>>> {
  const shown = new Map<string, Record<Layer, string>>();
  const allowed = {
    areas: Object.fromEntries(
      actions.flatMap((a) => (a.area ? [[a.area, 'allowed' as const]] : []))
    ),
    actions: Object.fromEntries(actions.map((a) => [a.id, 'allowed' as const])),
  };
  for (const layer of LAYERS) {
    const saved = {
      areas: layer.endsWith('area') ? allowed.areas : {},
      actions: layer.endsWith('action') ? allowed.actions : {},
    };
    for (const preset of PRESETS) {
      const { service } = createPermissionWorld({
        preset,
        ...(layer.startsWith('everyone') ? { defaults: saved } : {}),
        agents: [
          {
            id: 'ivo',
            name: 'ivo',
            projectPath: AGENT.agentPath,
            ...(layer.startsWith('agent') ? { permissions: saved } : {}),
          },
        ],
        extraActions: actions,
      });
      const page = await service.getAgent('ivo');
      const states = new Map(
        page.areas.flatMap((area) => area.actions.map((a) => [a.id, a.resolved.state] as const))
      );
      for (const [id, state] of states) {
        const row = shown.get(id) ?? ({} as Record<Layer, string>);
        row[layer] = (row[layer] ?? '') + { allowed: 'r', ask: 'a', blocked: 'x' }[state];
        shown.set(id, row);
      }
    }
  }
  return shown;
}

/**
 * Rows whose state is not what the gate answers our own team's turn below Full, by the reason.
 */
const PAGE_DIFFERS: Record<string, string[]> = {
  'a read runs in every preset; its row shows the area’s state': [
    'agents.placement',
    'binding_list',
    'binding_list_sessions',
    'mesh_inspect',
    'mesh_list',
    'mesh_query_topology',
    'mesh_status',
    'page.get',
    'page.list',
    'page.preview',
    'relay_list_adapters',
    'space-computers.get',
    'space-computers.list',
    'tasks.view_list',
    'tasks.view_run',
    'tasks.view_runs',
    'tasks_get_run_history',
    'tasks_list',
  ],
  'the answer depends on what the call would change; its row shows the area’s state': [
    'permissions.change',
  ],
  'the Full preset refuses it; its row shows Ask': ['operator.update_agent_boundaries'],
  'it must know who is calling, and a call inside the server names nobody': [
    'agent.send',
    'runs.halt',
  ],
  'only a person or a chat’s own shell opens it': [
    'chat.view_received_message',
    'page.opens',
    'tasks.view_connector_reads',
  ],
};

describe('the permissions page', () => {
  it('has a row for every action an agent can call, or a listed reason for none', () => {
    const without = actions
      .filter((action) => action.area === null && !isOtherDoor(action.id))
      .filter((action) => action.tier !== 'observe' || [...lettersOf(action.id)].join('') !== 'r')
      .map((action) => action.id);
    expect(without.sort()).toEqual(Object.values(NO_ROW).flat().sort());
  });

  it('shows what the gate answers our own turn, or is listed with a reason', async () => {
    const shown = await pageAnswers();
    const differs = [...shown]
      .filter(([id, row]) => {
        const gate = answers.get(id)!['team, below Full'];
        return LAYERS.some((layer) => gate[layer] !== row[layer]);
      })
      .map(([id]) => id);
    expect(differs.sort()).toEqual(Object.values(PAGE_DIFFERS).flat().sort());
  });
});
