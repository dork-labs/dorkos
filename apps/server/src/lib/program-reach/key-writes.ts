/**
 * What a program's key may change through a DorkOS tool, by the level its owner
 * set (spec `send-to-an-agent` §7.3).
 *
 * | Level         | A tool that changes something                                      |
 * | ------------- | ------------------------------------------------------------------ |
 * | Read only     | refused; also a key with no level, or one that cannot be read      |
 * | Ask first     | a person is asked, each time                                       |
 * | Act           | a person is asked for a destructive one, or new agent instructions |
 * | Full autonomy | runs, by the same permission gate as any caller                    |
 *
 * A capability in {@link FULL_ONLY} runs at Full autonomy alone: a key at any other level is
 * refused, and nobody is asked.
 *
 * It holds on the outside `/mcp` server, on `POST /api/capabilities/{id}/invoke`
 * and on a capability's own REST path, whose other bars still run. Over HTTP
 * there is one exception: the command line's saved key, used at this computer,
 * works as its owner's own command line and is refused only what no key may do.
 * A route written by hand has a rule of its own over the same levels
 * (`key-level-gate.ts`).
 *
 * {@link KEY_WRITES} holds the answer for every capability that changes
 * something and is not a person's alone. One with no answer is refused to every
 * key, and the census (`__tests__/key-writes-census.test.ts`) fails until
 * someone states one. The rule only tightens: the permission gate still runs.
 *
 * It asks who is calling. A live agent has its own level, so no rule is made for one.
 *
 * @module lib/program-reach/key-writes
 */
import { isExtensionCapabilityId, type CapabilityTier } from '@dorkos/shared/capabilities';
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { namedInstructionFields } from '../../services/core/operator/agent-file-inputs.js';
import type { FilesHold } from './file-doors.js';
import { NO_KEY_REFUSAL } from './no-key-doors.js';
import {
  LOWEST_LEVEL,
  filesHoldOf,
  isFullAutonomy,
  isSavedKey,
  programTurnOf,
} from './program-reach.js';

/**
 * A capability's answer for a program's key.
 *
 * - `level`: the table above.
 * - `full`: only a key at Full autonomy; any other is refused, with no card.
 * - `person`: never a key, whatever its level.
 * - `own`: the capability holds the key to a rule of its own.
 * - `reads`: its tier says `act`, but it changes nothing.
 * - `records`: it only notes what the caller saw go wrong, so every key may.
 */
type KeyWriteAnswer = 'level' | 'full' | 'person' | 'own' | 'reads' | 'records';

/** The capabilities a key runs by its level. */
const BY_LEVEL = [
  'agent.pause',
  'agent.resume',
  'agents.create_agent',
  'approvals.withdraw',
  'chat.send',
  'chat.start_spin_off',
  'chat.stop',
  'config.set_default_agent',
  'config.update',
  'connectors.approve_request',
  'connectors.cancel_held_action',
  'connectors.execute_destructive',
  'connectors.execute_write',
  'connectors.narrow_agent_access',
  'connectors.narrow_own_access',
  'connectors.request_connection',
  'connectors.undo_access_change',
  'diff.revert',
  'extensions.create_extension',
  'extensions.follow_folder',
  'extensions.init_server',
  'extensions.reload_extensions',
  'extensions.rescan',
  'extensions.test_extension',
  'files.copy',
  'heartbeat.end_beat',
  'local_browser.act',
  'local_browser.ask_person',
  'marketplace.check_files',
  'marketplace.clear_cache',
  'marketplace.create_package',
  'marketplace.create_source_refresh',
  'marketplace.create_update_check',
  'marketplace.install',
  'marketplace.link',
  'marketplace.prune_cache',
  'marketplace.review_held_back',
  'marketplace.uninstall',
  'marketplace.update',
  'mcp.add',
  'mcp.disable',
  'mcp.enable',
  'mcp.import',
  'mcp.poll_signin',
  'mcp.remove',
  'mcp.set_client',
  'mcp.signin',
  'mcp.test',
  'mcp.update',
  'memory.write',
  'mesh.deny_path',
  'mesh.discover_agents',
  'mesh.register_folder',
  'mesh.unregister_agent',
  'operator.config_patch',
  'operator.sidebar_add_to_group',
  'operator.sidebar_remove_from_group',
  'operator.update_agent',
  'operator.update_agent_boundaries',
  'operator.update_agent_config',
  'operator.update_agent_execution',
  'page.list_add',
  'page.new_password',
  'page.publish',
  'page.share_link',
  'page.share_password',
  'page.take_down',
  'page.unshare',
  'page.update',
  'permissions.change',
  'permissions.request_access',
  'profile.link_identity',
  'profile.remove_photo',
  'profile.unlink_identity',
  'profile.update',
  'read-cursors.advance',
  'relay.add_connection',
  'relay.add_mailbox',
  'relay.block_unclaimed_chat',
  'relay.create_binding',
  'relay.delete_binding',
  'relay.disable_adapter',
  'relay.enable_adapter',
  'relay.ignore_unclaimed_chat',
  'relay.leave_unclaimed_chat',
  'relay.notify_user',
  'relay.reload_adapters',
  'relay.reload_connections',
  'relay.remove_mailbox',
  'relay.save_connection',
  'relay.test_connection',
  'relay.turn_off_connection',
  'relay.turn_on_connection',
  'relay.update_binding',
  'runs.clear_turn_usage',
  'remote-access.close',
  'runtime-control.cancel',
  'runtime-control.prepare',
  'runtime-control.release',
  'runtimes.probe_account_usage',
  'runtimes.set_max_agent_chats',
  'session.compact',
  'shapes.fork',
  'sign-in-landings.retry',
  'tasks.create_task',
  'tasks.delete_task',
  'tasks.update_task',
  'templates.create',
  'templates.delete',
  'terminal.close',
  'tunnel.close_tunnel',
  'ui.approve_doc_route',
  'ui.click',
  'ui.configure_doc_channel',
  'ui.control',
  'ui.patch_canvas_state',
  'ui.press',
  'ui.record_start',
  'ui.record_stop',
  'ui.revoke_doc_route',
  'ui.screenshot',
  'ui.scroll',
  'ui.send_canvas_event',
  'ui.type',
  'wakes.cancel',
  'work-claims.claim',
  'work-claims.release',
  'work-graph.record-pr',
  'work-queue.configure',
] as const;

/** The capabilities only a key at Full autonomy runs. An id is here or in {@link BY_LEVEL}, never both. */
const FULL_ONLY = [
  'admin.restart',
  'connectors.request_review',
  'lan-access.set',
  'marketplace.apply_updates',
  'marketplace.create_dev_link',
  'marketplace.install_package',
  'marketplace.preview_package',
  'marketplace.uninstall_package',
  // An agent's setup, the words it runs on included.
  'mesh.update_agent',
  'relay.claim_chat',
  'runtimes.check_key',
  'runtimes.check_provider_key',
  'sessions.fork',
  'sessions.mark_opened',
  'sessions.reload_plugins',
  'sessions.run_command_intent',
  'sessions.send_widget_action',
  'sessions.update',
  'shapes.apply',
  'terminal.create',
  'workspaces.create_workspace',
  'workspaces.delete',
] as const;

/**
 * The answer for each capability that changes something, by id, or by
 * `<domain>.*` for a whole domain. An id wins.
 *
 * @internal Exported for testing.
 */
export const KEY_WRITES: Readonly<Record<string, KeyWriteAnswer>> = {
  // A room shows who wrote each thing, and a key has no name there. The room
  // routes refuse every key's write too (`PERSON_SESSION_REQUIRED`).
  'rooms.*': 'person',
  // Which spaces this DorkOS is connected to, and where the app was in each, are the owner's.
  'space-connections.*': 'person',
  // What the owner does in a space is theirs: a key has no place there.
  'spaces.*': 'person',
  // What waits in a chat runs as that chat's agent: a key sends a message of its own instead.
  'sessions.update_queued_message': 'person',
  'sessions.remove_queued_message': 'person',
  'sessions.send_queued_message': 'person',
  // Whether a tool runs is a person's own answer, in the app.
  'sessions.answer_ask': 'person',
  // So is the answer to an approval.
  'approvals.answer_approval': 'person',
  'approvals.dismiss_suggestion': 'person',
  'approvals.ask_again': 'person',
  // Syncing a project's agent files and moving a skill are a person's.
  'harness.create_sync': 'person',
  'harness.move_skill': 'person',
  // A person writes a report and presses Send.
  'feedback.create': 'person',
  // To-dos and promises are kept by an agent or a person, and a key is neither.
  'todo_promises.add': 'person',
  'todo_promises.update': 'person',
  'todos.add': 'person',
  'todos.run_again': 'person',
  'todos.update': 'person',
  // A person's own choice: which folder a chat link opens, and starting a chat there or with an
  // agent. Their paths ask for the person too.
  'sessions.save_location': 'person',
  'sessions.create_location_chat': 'person',
  'sessions.create_agent_chat': 'person',
  // The owner's say-so to end an agent's work: the capability's own bar refuses every key too.
  'sessions.switch_now': 'person',
  // A chat's own canvas, and where it goes on when its account ran out, are the person's: their
  // routes refuse every key's write.
  'sessions.continue': 'person',
  'sessions.wait_for_reset': 'person',
  'sessions.cancel_continue': 'person',
  'sessions.open_canvas_document': 'person',
  'sessions.update_canvas_document': 'person',
  'sessions.close_canvas_document': 'person',
  'sessions.set_canvas_editing': 'person',
  // One mini app's own data, secrets, settings and video links: its page, its person or an agent.
  'extensions.save_data': 'person',
  'extensions.save_prefs': 'person',
  'extensions.create_media_ticket': 'person',
  'extensions.set_secret': 'person',
  'extensions.remove_secret': 'person',
  'extensions.set_setting': 'person',
  'extensions.reset_setting': 'person',
  // What it sends as the person, from their own window: a forward, a reply, a read mark.
  'extensions.forward': 'person',
  'extensions.allow_forward': 'person',
  'extensions.drop_forward': 'person',
  'extensions.set_forward_agents': 'person',
  'extensions.reply_in_room': 'person',
  'extensions.mark_room_read': 'person',
  ...Object.fromEntries(BY_LEVEL.map((id) => [id, 'level' as const])),
  ...Object.fromEntries(FULL_ONLY.map((id) => [id, 'full' as const])),
  // Only a program may call these, and only for its own claims.
  'work-claims.create_program_claim': 'own',
  'work-claims.delete_program_claim': 'own',
  // A send runs at the key's own level; below Act, a halt stops only the key's own runs.
  'agent.send': 'own',
  'sessions.send_message': 'own',
  'runs.halt': 'own',
  // A document takes a page's events from the person or an agent in its room, and its owner
  // alone finishes a file save.
  'canvas.recover_doc_file_save': 'person',
  'canvas.send_doc_event': 'person',
  // The bell and its alerts are the owner's: each handler refuses every key itself.
  'notifications.mark_all_read': 'own',
  'notifications.mark_read': 'own',
  'push.remove_subscription': 'own',
  'push.save_subscription': 'own',
  // A report of what the caller saw go wrong; it changes nothing else.
  'errors.report': 'records',
  'sessions.report_stream_health': 'records',
  // Page hand-ins come from the app's window.
  'sessions.hand_in_page_captures': 'person',
  'sessions.hand_in_browser_result': 'person',
  'marketplace.create_dev_link_preview': 'reads',
  'relay.test_binding': 'reads',
  'sessions.read_app_resource': 'reads',
  'work-queue.read_agent': 'reads',
  'workbench.check_frame_scripts': 'reads',
  'workbench.check_port': 'reads',
  'workspaces.read_ports': 'reads',
};

/** A tool call a key may not make, as the tool error it answers. */
interface KeyRefusal {
  /** A sentence for the caller. */
  readonly error: string;
  /** `key_read_only`, `key_needs_full`, or `person_only` for what no key may do. */
  readonly code: 'key_read_only' | 'key_needs_full' | 'person_only';
}

/** One capability call, as the rule reads it. */
interface KeyCall {
  /** The capability's id. */
  readonly id: string;
  /** The tier the call is decided at. */
  readonly tier: CapabilityTier;
  /** The call's parsed input. */
  readonly input: unknown;
}

/** What one key may change, as the door that verified it built it. */
export interface KeyWrites {
  /**
   * The verified key's record id. A person's yes to a call this key makes is for
   * this key alone (`context/bound-caller.ts`). Absent only for a key with none.
   */
  readonly keyId?: string;
  /** Why the key may not run this capability, or `undefined` when it may. */
  refusal(id: string, tier: CapabilityTier): KeyRefusal | undefined;
  /** Whether a person is asked before the key makes this call. */
  asks(call: KeyCall): boolean;
  /**
   * Whether some level asks a person before a key makes this call, so the call
   * must be able to carry their yes. It doesn't read this key's level: the level
   * may change between the card and the retry, and the yes still has to fit.
   */
  mayAsk(id: string, tier: CapabilityTier): boolean;
  /**
   * Whether the key makes any change with nobody asked: at Full autonomy only.
   * For a route with no card to ask with (`key-level-gate.ts`).
   */
  runsUnasked(): boolean;
  /** Why the key has no files on this computer, or `undefined` when it has (`file-doors.ts`). */
  filesHold(): FilesHold | undefined;
}

const READ_ONLY: KeyRefusal = {
  error:
    'This key is Read only, so it can’t change anything. Its owner can raise its level in ' +
    'DorkOS: Settings → Login & security → Programs.',
  code: 'key_read_only',
};

const NEEDS_FULL: KeyRefusal = {
  error:
    'A key needs Full autonomy to do this. Its owner can set that in DorkOS: ' +
    'Settings → Login & security → Programs.',
  code: 'key_needs_full',
};

const PERSON_ONLY: KeyRefusal = {
  error: NO_KEY_REFUSAL,
  code: 'person_only',
};

/**
 * The level refusals' entries in the HTTP doors' table (`routes/capability-refusals.ts`),
 * keyed by tool code.
 */
export const KEY_WRITE_TOOL_REFUSALS = {
  KEY_READ_ONLY: { code: 'forbidden', detail: READ_ONLY.error },
  KEY_NEEDS_FULL: { code: 'forbidden', detail: NEEDS_FULL.error },
} as const;

/**
 * The stated answer for a capability, or `undefined` for one without.
 *
 * @param id - The capability's id.
 *
 * @internal Exported for testing.
 */
export function keyWriteAnswer(id: string): KeyWriteAnswer | undefined {
  // A mini app's tools share one answer: DorkOS can't know what each one does.
  if (isExtensionCapabilityId(id)) return 'level';
  if (Object.hasOwn(KEY_WRITES, id)) return KEY_WRITES[id];
  const domain = `${id.split('.')[0]}.*`;
  return Object.hasOwn(KEY_WRITES, domain) ? KEY_WRITES[domain] : undefined;
}

/** Whether a call only reads: an `observe` capability, unless it has a row of its own. */
function onlyReads(id: string, tier: CapabilityTier): boolean {
  return tier === 'observe' && !Object.hasOwn(KEY_WRITES, id);
}

/** Who a door's credential check resolved. */
interface KeyCallerFacts {
  /** The agent its token resolved to, if any. */
  readonly identity?: { readonly inactive?: unknown };
  /** The session gate's user. */
  readonly user?: { readonly credential?: string; readonly credentialId?: string | undefined };
}

/** The verified key behind a call with no live agent, or `undefined` when there is none. */
function keyBehind({ identity, user }: KeyCallerFacts): { readonly id?: string } | undefined {
  if (identity !== undefined && identity.inactive === undefined) return undefined;
  if (user?.credential !== 'api-key') return undefined;
  return user.credentialId ? { id: user.credentialId } : {};
}

/**
 * Whether a key's level decides if a person is asked before this call. The one
 * read with a row, a request for access, asks a person itself.
 */
function asksByLevel(id: string, tier: CapabilityTier): boolean {
  return tier !== 'observe' && keyWriteAnswer(id) === 'level';
}

/** The rule for a key at the level `level` answers. */
function byLevel(level: () => TurnPermissionLevel, keyId: string | undefined): KeyWrites {
  return {
    ...(keyId === undefined ? {} : { keyId }),
    refusal(id, tier) {
      if (onlyReads(id, tier)) return undefined;
      const answer = keyWriteAnswer(id);
      if (answer === undefined || answer === 'person') return PERSON_ONLY;
      if (answer === 'full') return isFullAutonomy(level()) ? undefined : NEEDS_FULL;
      return answer === 'level' && level().reach === 'read' ? READ_ONLY : undefined;
    },
    asks({ id, tier, input }) {
      if (!asksByLevel(id, tier)) return false;
      const { asks } = level();
      if (asks !== 'when-risky') return asks === 'always';
      return tier === 'destructive' || rewritesInstructions(id, input);
    },
    mayAsk: asksByLevel,
    runsUnasked: () => isFullAutonomy(level()),
    filesHold: () => filesHoldOf(keyId),
  };
}

/** Whether a call changes the words an agent runs on. */
function rewritesInstructions(id: string, input: unknown): boolean {
  return id === 'operator.update_agent' && namedInstructionFields(input).length > 0;
}

/** The rule for the command line's saved key at this computer. */
const SAVED_KEY_HERE: KeyWrites = {
  refusal: (id, tier) =>
    !onlyReads(id, tier) && keyWriteAnswer(id) === 'person' ? PERSON_ONLY : undefined,
  asks: () => false,
  mayAsk: () => false,
  runsUnasked: () => true,
  filesHold: () => undefined,
};

/**
 * The rule for a key, or `undefined` for any other caller. The level is read on
 * each question, so a change holds at once.
 *
 * @param caller - Who the door's credential check resolved.
 */
export function keyWritesOf(caller: KeyCallerFacts): KeyWrites | undefined {
  const key = keyBehind(caller);
  if (!key) return undefined;
  const { id } = key;
  // A key with no record id has no level to read, so it is Read only.
  return byLevel(() => (id === undefined ? LOWEST_LEVEL : programTurnOf(id).bound), id);
}

/**
 * The rule for a key over HTTP, on `POST /api/capabilities/{id}/invoke` and on a
 * capability's own REST path: {@link keyWritesOf}, but the command line's saved
 * key at this computer is refused only what no key may do. A key the server
 * can't tell is the saved one is any other key.
 *
 * @param caller - Who the session gate resolved.
 * @param atThisComputer - Whether the request came from this computer (`isAtThisComputer`).
 */
export async function invokeKeyWritesOf(
  caller: KeyCallerFacts,
  atThisComputer: () => boolean
): Promise<KeyWrites | undefined> {
  const id = keyBehind(caller)?.id;
  if (id !== undefined && atThisComputer() && (await isSavedKey(id))) {
    return { ...SAVED_KEY_HERE, keyId: id };
  }
  return keyWritesOf(caller);
}
