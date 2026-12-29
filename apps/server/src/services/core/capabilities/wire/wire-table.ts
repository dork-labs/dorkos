/**
 * What the home does with a DorkOS tool call that comes from an agent
 * computer (spec `space-computer-contract` §5.3, step W12, DOR-5291; signed by
 * Security 2026-11-25 and 2026-12-12).
 *
 * On the role's own server, `hub-owned.ts` refuses what only the hub may do.
 * Over the wire the home decides instead, keyed on the CALLING computer's
 * record, never on the home's own role and never on anything the computer
 * sent: whether the space's owner linked that computer is read from the
 * record's `linkedBy` (`linkedByOwner`).
 *
 * The rows, first match wins, stricter rows first:
 *
 * | # | The action | Owner linked | Someone else linked |
 * | - | --- | --- | --- |
 * | 1 | writes the computer record, a placement or the machine list | refused | refused |
 * | 2 | bucket 3 | refused | refused |
 * | 3 | bucket 2 | always a card | refused |
 * | 4 | hub-owned, in no bucket and not on the hold list | refused | refused |
 * | 5 | bucket 1 | as local | refused |
 * | 6 | hub-owned and on the hold list | as local | refused |
 * | 7 | on the hold list, not hub-owned | as local | always a card |
 * | 8 | the six account reads (`HUB_ACCOUNT_READS`) | as local | refused |
 * | 8b | any other `cloud.*` action (an account write) | refused | refused |
 * | 8c | has an input rule that holds this call | rows 9 and 10 | always a card |
 * | 9 | any other `destructive` action | always a card | always a card |
 * | 10 | anything else | as local | as local |
 *
 * Rows 5 to 8 decide a call as local whatever its tier: on a computer the
 * owner linked the caller is our own agent, and no approval is added for it
 * because the call came over the wire (Security and the architect, PR 1). An
 * action that asks locally asks here too, and the audit row names the
 * computer.
 *
 * "As local" means the home's one gate decides it exactly as for a turn on
 * the home, at the run's level and marks: the hold list then asks only when
 * the run carries an outsider mark, as it does locally. "Always a card" means
 * the gate's own card, raised whatever the marks, never a new kind of card.
 *
 * **Row 8c runs the action's own input rule** (`registerMarkedHoldByInput`): the
 * one that decides, from a call's arguments, whether it reaches outside the team.
 * On a computer someone else linked it decides every call, whatever the run's
 * marks; a call it does not hold goes on to rows 9 and 10. On a computer the
 * owner linked, the gate asks the same rule for a marked run, as for a local
 * turn. The rule runs once per call ({@link wireCallOf}), before the card's words
 * are built, so the card and the send follow one answer. A rule that throws
 * holds the call, and so does one with no call to read.
 *
 * **Row 1's rule is the computer record's own** (`services/space-computers/
 * record-writes.ts`), the one its census holds too. Startup hands it in once
 * ({@link handComputerRecordRule}), as it hands the extension-start reader its
 * records, so this file imports nothing from that domain. Until it is handed
 * in, every action that is not a read counts as a record write and is refused:
 * a home that has not finished starting takes nothing from another computer.
 *
 * **A hub-owned id in no bucket is refused** (row 4), so an id added to
 * `HUB_OWNED_ACTIONS` later is refused over the wire until a change Security
 * reads files it. {@link WIRE_UNBUCKETED} names the ones left that way on
 * purpose; the table's test fails for any other.
 *
 * @module services/core/capabilities/wire/wire-table
 */
import {
  HUB_ACCOUNT_READS,
  HUB_OWNED_ACTIONS,
  type SealableAction,
} from '@dorkos/shared/hub-owned-actions';
import { HELD_IN_A_MARKED_TURN } from '../marked-turn-holds.js';
import { hasMarkedHoldByInput, markedHoldByInput } from '../pre-gate-refusals.js';

/**
 * Bucket 1: run at the agent's level, as on a Mac. A schedule, a page, the
 * sidebar, a package it writes, its own seat, and sending to another agent or
 * taking back that run (DOR-5319) are the agent's work, decided by the same
 * rules wherever the agent runs; the two requests only ask a person. Pausing
 * and resuming an agent never ask, so they are never in bucket 2.
 *
 * @internal Exported for testing.
 */
export const WIRE_BUCKET_1: ReadonlySet<string> = new Set([
  'tasks_create',
  'tasks_update',
  'tasks_delete',
  'agent.send',
  'runs.halt',
  'permissions.request_access',
  'connectors.request_connection',
  'agent.pause',
  'agent.resume',
  'page.publish',
  'page.update',
  'page.take_down',
  'runtimes.set_max_agent_chats',
  'mcp.poll_signin',
  'marketplace.create_package',
  'operator.sidebar_add_to_group',
  'operator.sidebar_remove_from_group',
  'rooms.reseat',
]);

/**
 * Bucket 2: always held for a card on the home. A change to the home's agents,
 * packages or connections from another computer needs a person's yes there.
 *
 * @internal Exported for testing.
 */
export const WIRE_BUCKET_2: ReadonlySet<string> = new Set([
  'create_agent',
  'operator.update_agent_boundaries',
  'operator.update_agent_execution',
  'operator.update_agent_config',
  'mesh_unregister',
  'marketplace.uninstall',
  'relay_enable_adapter',
  'relay_disable_adapter',
  'relay_reload_adapters',
  'binding_delete',
]);

/**
 * Bucket 3: refused. The home's own registry and permissions change only on
 * the home, and an action that runs code or names a path on the home is not
 * taken from another computer.
 *
 * @internal Exported for testing.
 */
export const WIRE_BUCKET_3: ReadonlySet<string> = new Set([
  'permissions.change',
  'mesh_register',
  'mesh_discover',
  'mesh_deny',
  'create_extension',
  'reload_extensions',
  'test_extension',
  'marketplace.link',
  'mcp.test',
  'mcp.browser_preset',
  // The app's own way to change an agent; an agent uses `operator.update_agent`.
  'mesh.update_agent',
]);

/**
 * Hub-owned ids no bucket names yet, refused over the wire until one does.
 * Each is a change a Security read files (its W12 review names where each
 * goes); filing one moves it out of here and into a bucket.
 *
 * @internal Exported for testing.
 */
export const WIRE_UNBUCKETED: ReadonlySet<string> = new Set([
  'mesh.register_agent',
  'mesh.remove_agent',
  'mesh.delete_agent_data',
  'mesh.deny_folder',
  'mesh.clear_denial',
  'mesh.set_access_rule',
  'extensions.rescan',
  'extensions.follow_folder',
  'extensions.init_server',
  'extensions.save_data',
  'extensions.save_prefs',
  'extensions.create_media_ticket',
  'extensions.set_secret',
  'extensions.remove_secret',
  'extensions.set_setting',
  'extensions.reset_setting',
  'extensions.answer_decision',
  'extensions.answer_offer',
  'extensions.answer_own_decision',
  'extensions.forward',
  'extensions.allow_forward',
  'extensions.drop_forward',
  'extensions.set_forward_agents',
  'extensions.reply_in_room',
  'extensions.mark_room_read',
  'extensions.set_room_access',
  'extensions.start_work',
  'relay.update_binding',
  'relay.widen_binding',
  'relay.ignore_unclaimed_chat',
  'relay.block_unclaimed_chat',
  'relay.leave_unclaimed_chat',
  'relay.claim_chat',
  'local-browser.create_profile',
  'local-browser.forget_sign_ins',
  'local-browser.delete_profile',
  'local-browser.open_window',
  'local-browser.share_profile',
  'local-browser.select_tab',
  'local-browser.navigate',
  'local-browser.take_over',
  'local-browser.step_history',
  'local-browser.pause',
  'local-browser.resume',
  'local-browser.open_sign_in_window',
  'local-browser.finish_sign_in',
  'local-browser.hand_back',
  'local-browser.stop_handoff',
  'local-browser.disconnect',
  'relay.test_connection',
  'relay.add_connection',
  'relay.save_connection',
  'relay.confirm_connection_settings',
  'relay.unconfirm_connection_settings',
  'relay.remove_connection',
  'relay.remove_dead_letters',
  'relay.remove_mailbox',
  'relay.test_binding',
  'diff.revert',
  'relay.add_mailbox',
  'admin.restart',
  'config.set_default_agent',
  'templates.create',
  'templates.delete',
  'workbench.check_frame_scripts',
  'shapes.fork',
  'shapes.apply',
  'remote-access.close',
  'tunnel.close_tunnel',
  'rooms.save_file',
  'rooms.update_file',
  'rooms.delete_file',
  'rooms.create_file_from_attachment',
  'rooms.repair_files',
  'sessions.read_app_resource',
  // Changed from the home's own app, or in connected apps, which no agent computer reaches yet.
  'connectors.narrow_own_access',
  'connectors.narrow_agent_access',
  'connectors.approve_request',
  'connectors.undo_access_change',
  'relay.reload_connections',
  'relay.turn_on_connection',
  'relay.turn_off_connection',
  'marketplace.clear_cache',
  'marketplace.prune_cache',
  'marketplace.review_held_back',
  'marketplace.check_files',
  'marketplace.create_source_refresh',
  'marketplace.install_package',
  'marketplace.preview_package',
  'marketplace.apply_updates',
  'marketplace.create_dev_link',
  'marketplace.uninstall_package',
  'workspaces.create_workspace',
  'workspaces.delete',
  'rooms.remove_member',
  'rooms.promote_hold',
  'rooms.update_canvas_diff',
  'rooms.halt',
  'rooms.halt_agent',
  'rooms.merge_work',
  'rooms.open',
  'rooms.change_settings',
  'rooms.seat_member',
  'rooms.set_member_response',
  'rooms.move_seat',
  'rooms.rename_author',
  'rooms.follow',
  'rooms.unfollow',
  'rooms.share_view',
  'rooms.mark_canvas_viewing',
  'rooms.start_files',
  'notifications.mark_read',
  'notifications.mark_all_read',
  'push.save_subscription',
  'push.remove_subscription',
  'profile.update',
  'profile.remove_photo',
  'profile.link_identity',
  'profile.unlink_identity',
  'read-cursors.advance',
  'runtime-control.prepare',
  'runtime-control.release',
  'runtime-control.cancel',
  'sessions.report_stream_health',
  'sessions.send_queued_message',
  'sessions.run_command_intent',
  'sessions.send_widget_action',
  'sessions.mark_opened',
  'sessions.update',
  'sessions.fork',
  'sessions.reload_plugins',
  'sessions.switch_now',
  'sessions.hand_in_page_captures',
  'sessions.hand_in_browser_result',
  'sessions.open_canvas_document',
  'sessions.update_canvas_document',
  'sessions.close_canvas_document',
  'sessions.set_canvas_editing',
  'sessions.continue',
  'sessions.wait_for_reset',
  'sessions.cancel_continue',
  'sessions.save_location',
  'sessions.create_location_chat',
  'sessions.create_agent_chat',
  'errors.report',
  'workbench.check_port',
  'workspaces.read_ports',
  'sign-in-landings.retry',
  'cloud.start_community',
  'cloud.take_community_claim_link',
  'cloud.keep_community',
  'cloud.restore_community',
  'cloud.cancel_move',
  'marketplace.create_dev_link_preview',
  'marketplace.create_update_check',
  'cloud.unlink_account',
  'tunnel.open_tunnel',
  'harness.create_sync',
  'harness.move_skill',
  'lan-access.set',
  'session-relay.link_hub',
  'session-relay.set_level',
  'feedback.create',
  'runtimes.check_key',
  'runtimes.check_provider_key',
  'connectors.request_review',
]);

/** What the home does with one call from an agent computer. */
export type WireRule =
  /** Refused before anything else, never approvable. */
  | { readonly kind: 'refused'; readonly message: string }
  /** The gate's own card, whatever the marks. */
  | { readonly kind: 'always-card' }
  /** Decided by the gate exactly as for a local turn. */
  | { readonly kind: 'as-local' };

/** The calling computer, as the home's record says it is. */
export interface WireCallingComputer {
  /** Whether the space's owner linked it, read per call from the record's `linkedBy`. */
  readonly ownerLinked: boolean;
}

/** One call, as row 8c reads it. Made by {@link wireCallOf}. */
export interface WireCall {
  /** Whether the action's own input rule holds this call. */
  readonly heldByInput: (id: string) => boolean;
}

/**
 * One call for the table to read: its arguments and verified caller. Each input rule runs at most
 * once, at the first ask, and every later ask gets the same answer.
 *
 * @param facts - The parsed input, and the chat and agent the home verified.
 */
export function wireCallOf(facts: Parameters<typeof markedHoldByInput>[1]): WireCall {
  const answers = new Map<string, boolean>();
  return {
    heldByInput: (id) => {
      const known = answers.get(id);
      if (known !== undefined) return known;
      const held = markedHoldByInput(id, facts) !== undefined;
      answers.set(id, held);
      return held;
    },
  };
}

/** Where an agent runs, and the computers themselves, are a person's to change. */
const PLACEMENT_MESSAGE = 'Where an agent runs is a person’s decision. Ask them on the home.';

/** Refused on a computer someone else linked. */
const NOT_OWNER_LINKED_MESSAGE =
  'This computer was not linked by this space’s owner, so it cannot do that.';

/** A hub-owned action refused over the wire, in the words `hub-owned.ts` uses. */
function hubOwnedMessage(what: string): string {
  return `This runs on another computer. Only its home changes its ${what}.`;
}

/** The DorkOS account is the home's: its writes are never taken from another computer. */
const ACCOUNT_MESSAGE =
  'This runs on another computer. Its home’s DorkOS account changes only there.';

/** Said for every call that is not a read while the home has no record rule yet. */
const NOT_READY_MESSAGE = 'This home is still starting. Try again in a moment.';

/** The computer record's rule for row 1, handed in once by startup; unset until then. */
let recordRule: ((id: string) => boolean) | undefined;

/**
 * Hand the table the computer record's own rule for which ids write the record, a placement or
 * the machine list (`writesComputerRecord`). Startup calls it once; the same rule again is a
 * no-op, and any other rule throws, so nothing can swap it after startup.
 *
 * @param rule - The record domain's rule.
 * @throws When a different rule was already handed in.
 */
export function handComputerRecordRule(rule: (id: string) => boolean): void {
  if (recordRule === undefined) recordRule = rule;
  else if (recordRule !== rule) throw new Error('The computer record rule is already set.');
}

/**
 * Row 1: the refusal for a call that writes the computer record, a placement or the machine
 * list; with no rule handed in yet, for every call that is not a read.
 */
function recordWriteRefusal(action: SealableAction): WireRule | undefined {
  if (action.tier === 'observe') return undefined;
  if (recordRule === undefined) return { kind: 'refused', message: NOT_READY_MESSAGE };
  return recordRule(action.id) ? { kind: 'refused', message: PLACEMENT_MESSAGE } : undefined;
}

/**
 * What the home does with one call an agent computer made.
 *
 * Pass the action as the gate sees it (`gateViewOf`), never the registry's raw
 * capability: a tool that moved onto the registry under a dotted id
 * (`agents.create_agent`) is filed here under its old gate name
 * (`create_agent`), and only the gate view carries that name.
 *
 * @param action - The action the call reaches, as the gate sees it.
 * @param computer - The calling computer, from the home's record.
 * @param call - The call itself, for row 8c. Left out where only a refusal is asked about (a tools
 *   list, the first refusal): an action with an input rule is then held, and no rule runs.
 */
export function wireRuleOf(
  action: SealableAction,
  computer: WireCallingComputer,
  call?: WireCall
): WireRule {
  const { id } = action;
  const hubOwned = HUB_OWNED_ACTIONS.get(id);
  const held = HELD_IN_A_MARKED_TURN.has(id);
  const notOwners: WireRule = { kind: 'refused', message: NOT_OWNER_LINKED_MESSAGE };
  const local: WireRule = { kind: 'as-local' };
  const recordWrite = recordWriteRefusal(action);
  if (recordWrite) return recordWrite;
  if (WIRE_BUCKET_3.has(id)) return { kind: 'refused', message: hubOwnedMessage(hubOwned ?? id) };
  if (WIRE_BUCKET_2.has(id)) return computer.ownerLinked ? { kind: 'always-card' } : notOwners;
  if (hubOwned !== undefined && !WIRE_BUCKET_1.has(id) && !held) {
    return { kind: 'refused', message: hubOwnedMessage(hubOwned) };
  }
  if (WIRE_BUCKET_1.has(id) || hubOwned !== undefined) {
    return computer.ownerLinked ? local : notOwners;
  }
  if (held) return computer.ownerLinked ? local : { kind: 'always-card' };
  if (HUB_ACCOUNT_READS.has(id)) return computer.ownerLinked ? local : notOwners;
  if (id.startsWith('cloud.')) return { kind: 'refused', message: ACCOUNT_MESSAGE };
  if (!computer.ownerLinked && hasMarkedHoldByInput(id) && (call?.heldByInput(id) ?? true)) {
    return { kind: 'always-card' };
  }
  if (action.tier === 'destructive') return { kind: 'always-card' };
  return local;
}
