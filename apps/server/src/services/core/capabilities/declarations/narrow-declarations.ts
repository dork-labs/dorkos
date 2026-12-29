/**
 * Declarations only a reviewed list of capabilities may make. Each one lets a
 * call skip a protection every other capability keeps, so `composeRegistry`
 * refuses it on any id not named here, and a new one is a reviewed edit.
 *
 * @module services/core/capabilities/declarations/narrow-declarations
 */
import {
  CONNECTOR_PROGRAM_DOORS,
  DECISION_SUBJECTS,
  FRONT_DOOR_SUBJECTS,
  LOCAL_BROWSER_PERSON_ONLY,
  PACKAGE_SOURCE_WRITES,
  PLACE_SENTENCES,
  runsPersonBar,
  type HttpRequestFact,
} from '@dorkos/shared/capabilities';
import { assertRaisedHintsOnly } from './annotation-hints.js';
import type { CapabilityDefinition, CapabilityNetworkMode } from '../capability-definition.js';
import type { ConfirmFirstBar } from './confirm-first.js';
import { assertStepUpHold } from './step-up-hold.js';
import { assertTryFirst } from './try-first.js';
import { assertGateActionId } from './gate-action.js';
import { assertRequires } from './requires.js';
import { assertExperiment } from './experiment-gate.js';
import { assertRoomCaller } from './room-caller.js';
import { assertMiniAppBar } from './bars/mini-app-bar.js';
import { assertCallerSplit } from '../caller-split/declaration.js';
import { UNRECORDED_CAPABILITY_IDS } from '../context/unrecorded-call.js';

/** The one request fact each of these capabilities may read with no caller bar in front of it. */
const BARLESS_FACT: Readonly<Record<string, HttpRequestFact | undefined>> = {
  'config.update': 'configWrite',
  'config.get': 'configCaller',
  'lan-access.set': 'frontDoorPerCall',
};

/** The request facts that are themselves the bar, asked per call. Only their one capability reads them. */
const PER_CALL_FACTS: readonly HttpRequestFact[] = ['configWrite', 'frontDoorPerCall'];

/**
 * The only capabilities that may declare `cancelWindow`, the 60-second hold
 * that stands in for an approval card (spec `trusted-by-default-flip` §5.6).
 */
const CANCEL_WINDOW_CAPABILITY_IDS: ReadonlySet<string> = new Set([
  'connectors.execute_destructive',
]);

/**
 * The only capabilities that may declare a network mode (`network`), each with
 * the one mode it may declare (ADR 261125-114705, decision 3). A network
 * sign-in otherwise acts at the computer (DOR-2969).
 *
 * - `lowers-power`: actions that only lower an agent's power, which a person
 *   on the network must be able to take: pausing an agent, and stopping a chat
 *   or one of its background tasks (DOR-4978). And, behind the account-decision
 *   bar, the connection writes the owner can undo from the network: leaving an
 *   agent out, stopping the every-agent share, taking back an agent's yes
 *   (DOR-4977); the mount refuses them from a device that doesn't prove the owner.
 * - `person-held`: a person's own to-do writes, which the app makes from any
 *   device on purpose (DOR-5070); the mount holds them to the network hold. And
 *   the owner's answer to the credits offer, which a phone could always give:
 *   Not now runs; Use credits is confirm-first, and the front-door bar refuses
 *   it from the network before anything is held.
 * - `handler-rules`: a hand route that answered the network on purpose, once it
 *   moves (DOR-4978). Each id joins here with its batch, and its route must be
 *   a `handler-rules` row of `http/hand-routes/network-reach.baseline.json`,
 *   which holds the one-line reason and the rules its handler keeps
 *   (`http/__tests__/network-reach-census.test.ts`).
 *
 * @internal Exported for testing.
 */
export const NETWORK_MODE_CAPABILITY_IDS: ReadonlyMap<string, CapabilityNetworkMode> = new Map([
  ['agent.pause', 'lowers-power'],
  ['sessions.interrupt', 'lowers-power'],
  ['sessions.stop_task', 'lowers-power'],
  ['chat.stop_background_work', 'lowers-power'],
  // Stopping a watch: nothing more can wake the chat (one-wake §8.1, DOR-3563).
  ['wakes.cancel', 'lowers-power'],
  // The owner's connection writes that only take power away (DOR-4977, Security t2d 12-04).
  ['connectors.leave_agent_out', 'lowers-power'],
  ['connectors.stop_every_agent_share', 'lowers-power'],
  ['connectors.stop_agent_allowance', 'lowers-power'],
  ['todos.add_as_person', 'person-held'],
  ['todos.change_as_person', 'person-held'],
  // As a reopen on `todos.change_as_person` asks for a run, so does this (DOR-5703).
  ['todos.run_again_as_person', 'person-held'],
  ['todos.change_promise', 'person-held'],
  ['todos.confirm_promise', 'person-held'],
  ['heartbeat.choose_triage_credits', 'person-held'],
  // A person's memory-tidy writes; a held device is refused in the handler (DOR-4308, Security S4).
  ['memory.tidy_now', 'person-held'],
  ['memory.tidy_undo', 'person-held'],
  ['memory.tidy_mode', 'person-held'],
  // Network batch 1 (DOR-4978): each a `handler-rules` row whose handler keeps no rule.
  ['notifications.mark_all_read', 'handler-rules'],
  ['notifications.mark_read', 'handler-rules'],
  ['push.save_subscription', 'handler-rules'],
  ['push.remove_subscription', 'handler-rules'],
  ['errors.report', 'handler-rules'],
  ['feedback.create', 'handler-rules'],
  ['workbench.check_port', 'handler-rules'],
  ['workbench.check_frame_scripts', 'handler-rules'],
  // The account bucket (DOR-4978): behind the account-decision bar, each keeping no rule.
  ['connectors.revoke_mini_app_access', 'handler-rules'],
  ['connectors.set_chat_connection', 'handler-rules'],
  // Pausing a connected account (DOR-4977): its handler keeps the `owner-lowers` rule.
  ['connectors.pause_connection', 'handler-rules'],
  // Removing an app's updates (DOR-5520): its handler keeps the `owner-lowers` rule.
  ['connectors.remove_event_subscription', 'handler-rules'],
  // The chats train (t3, DOR-4978): a window's missed-turn report, whose handler keeps no rule.
  ['sessions.report_stream_health', 'handler-rules'],
  // A chat's settings: its handler keeps `no-raise`, so a mode only goes down from the network.
  ['sessions.update', 'handler-rules'],
  // A chat's own canvas and cancelling its handoff (DOR-4978): signed rows that keep no rule.
  ['sessions.open_canvas_document', 'handler-rules'],
  ['sessions.update_canvas_document', 'handler-rules'],
  ['sessions.close_canvas_document', 'handler-rules'],
  ['sessions.set_canvas_editing', 'handler-rules'],
  ['sessions.cancel_continue', 'handler-rules'],
  ['sessions.wait_for_reset', 'handler-rules'],
  // Going on with a chat on another account (DOR-4978): the turn a held caller starts stays bounded.
  ['sessions.continue', 'handler-rules'],
  // Saving a chat folder, and starting a chat in one or with an agent: signed `handler-rules` rows
  // whose handlers keep no rule.
  ['sessions.save_location', 'handler-rules'],
  ['sessions.create_location_chat', 'handler-rules'],
  ['sessions.create_agent_chat', 'handler-rules'],
  // Showing a tool server's app inside a chat (DOR-4978): its signed row keeps no rule.
  ['sessions.read_app_resource', 'handler-rules'],
  // Sending a chat a message (DOR-4978): its turn is held as a turn from the network is.
  ['sessions.send_message', 'handler-rules'],
  // Changing a message that waits on a chat (DOR-4978): new words are held as a turn from the
  // network is; taking one off or sending it now keeps no rule.
  ['sessions.update_queued_message', 'handler-rules'],
  ['sessions.remove_queued_message', 'handler-rules'],
  ['sessions.send_queued_message', 'handler-rules'],
  // A runtime's own command runs at the chat's level; a widget click is held as a turn from the
  // network is; an answer from there is never a yes (DOR-4978).
  ['sessions.run_command_intent', 'handler-rules'],
  ['sessions.send_widget_action', 'handler-rules'],
  ['sessions.answer_ask', 'handler-rules'],
  // Forking a chat, reloading its plugins, Switch now, and what its preview page reported
  // (DOR-4978): their signed rows keep no rule, and Switch now keeps its owner bar.
  ['sessions.fork', 'handler-rules'],
  ['sessions.reload_plugins', 'handler-rules'],
  ['sessions.switch_now', 'handler-rules'],
  ['sessions.hand_in_page_captures', 'handler-rules'],
  ['sessions.hand_in_browser_result', 'handler-rules'],
  // An event a canvas document's page sends (DOR-4978): its signed row keeps no rule.
  ['canvas.send_doc_event', 'handler-rules'],
  // The claim feed's quiet answers (DOR-4978): `handler-rules` rows whose handler keeps no rule.
  ['relay.ignore_unclaimed_chat', 'handler-rules'],
  ['relay.block_unclaimed_chat', 'handler-rules'],
  ['relay.leave_unclaimed_chat', 'handler-rules'],
  // The A1 train, bucket t7 (DOR-4978): signed `handler-rules` rows whose handlers keep no rule.
  ['extensions.follow_folder', 'handler-rules'],
  ['workspaces.read_ports', 'handler-rules'],
  // One mini app's own writes, and a person's answers to what it asks (DOR-4978). The answers'
  // handlers keep the `no-yes` rule; the rest keep none.
  ['extensions.save_data', 'handler-rules'],
  ['extensions.save_prefs', 'handler-rules'],
  ['extensions.create_media_ticket', 'handler-rules'],
  ['extensions.answer_decision', 'handler-rules'],
  ['extensions.answer_offer', 'handler-rules'],
  ['extensions.answer_own_decision', 'handler-rules'],
  // What a mini app sends or starts for the person: its turn is held from the network.
  ['extensions.forward', 'handler-rules'],
  ['extensions.reply_in_room', 'handler-rules'],
  ['extensions.mark_room_read', 'handler-rules'],
  ['extensions.start_work', 'handler-rules'],
  // The person's profile writes and read cursors (DOR-4978): `handler-rules` rows whose
  // handlers keep no rule, each acting on the caller's room author.
  ['profile.update', 'handler-rules'],
  ['profile.remove_photo', 'handler-rules'],
  ['profile.link_identity', 'handler-rules'],
  ['profile.unlink_identity', 'handler-rules'],
  ['read-cursors.advance', 'handler-rules'],
  // Network batch 2 (DOR-4978): each a `handler-rules` row whose handler keeps no rule.
  ['marketplace.clear_cache', 'handler-rules'],
  ['marketplace.prune_cache', 'handler-rules'],
  ['marketplace.review_held_back', 'handler-rules'],
  ['marketplace.check_files', 'handler-rules'],
  ['marketplace.preview_package', 'handler-rules'],
  ['shapes.fork', 'handler-rules'],
  ['config.set_default_agent', 'handler-rules'],
  ['config.update', 'handler-rules'],
  // DorkBot's first-run welcome (DOR-4978): its signed row keeps only the owner bar, no rule.
  ['onboarding.post_welcome', 'handler-rules'],
  // The agent computer's writes (DOR-4978): each row keeps only the account-owner bar, no rule.
  ['computers.create', 'handler-rules'],
  ['computers.start', 'handler-rules'],
  ['computers.stop', 'handler-rules'],
  ['computers.open_sign_in_window', 'handler-rules'],
  ['computers.start_chat', 'handler-rules'],
  ['computers.take_control', 'handler-rules'],
  ['computers.return_control', 'handler-rules'],
  ['computers.send_input', 'handler-rules'],
  // The DorkOS account's owner writes that take no hold (DOR-4978): their signed rows keep only
  // the owner bar, now the declared `account-owner` bar, and no rule.
  ['cloud.cancel_link_flow', 'handler-rules'],
  ['cloud.check_account_link', 'handler-rules'],
  ['cloud.release_seat', 'handler-rules'],
  // Choosing a credits default keeps `no-raise`: turning credits on is held behind the front door.
  ['cloud.set_default_credits', 'handler-rules'],
  ['cloud.undo_filled_credits', 'handler-rules'],
  ['cloud.dismiss_credits_notice', 'handler-rules'],
  ['cloud.cancel_move', 'handler-rules'],
  // A person's room controls (DOR-4978): their signed rows keep the room routes' own caller
  // (`http.roomCaller`), which answers a non-member 404 first, and no rule.
  ['rooms.remove_member', 'handler-rules'],
  ['rooms.halt', 'handler-rules'],
  ['rooms.halt_agent', 'handler-rules'],
  ['rooms.promote_hold', 'handler-rules'],
  // Opening a canvas document's discussion (DOR-4978): behind the same room caller, no rule.
  ['rooms.discuss_canvas_document', 'handler-rules'],
  // Opening and changing a room, its members and handles, and talking in one (DOR-4978): the same
  // caller, asked after the input. A post's turns keep the caller's own bound, and an agent is
  // renamed only over an encrypted connection.
  ['rooms.open', 'handler-rules'],
  ['rooms.change_settings', 'handler-rules'],
  ['rooms.seat_member', 'handler-rules'],
  ['rooms.set_member_response', 'handler-rules'],
  ['rooms.move_seat', 'handler-rules'],
  ['rooms.rename_author', 'handler-rules'],
  ['rooms.post_message', 'handler-rules'],
  ['rooms.reply_in_thread', 'handler-rules'],
  ['rooms.toggle_reaction', 'handler-rules'],
  // Following somebody's browser in a room (DOR-4978): the same caller, a person only.
  ['rooms.follow', 'handler-rules'],
  ['rooms.unfollow', 'handler-rules'],
  ['rooms.share_view', 'handler-rules'],
  // Changing a room's canvas (DOR-4978): the same caller, any member; what they look at, a person.
  ['rooms.open_canvas_document', 'handler-rules'],
  ['rooms.change_canvas_document', 'handler-rules'],
  ['rooms.close_canvas_document', 'handler-rules'],
  ['rooms.mark_canvas_editing', 'handler-rules'],
  ['rooms.mark_canvas_viewing', 'handler-rules'],
  // Removing a group of Relay's dead letters (DOR-4978): its signed row keeps the account-owner
  // bar, and no rule.
  ['relay.remove_dead_letters', 'handler-rules'],
  // The preset and the defaults (DOR-4978): signed `handler-rules` rows behind the
  // decision-authority bar whose handler keeps `no-raise`, in the hold's `when`.
  ['permissions.set_preset', 'handler-rules'],
  ['permissions.set_defaults', 'handler-rules'],
]);

/**
 * The only capabilities that may declare a confirm-first hold (`confirmFirst`,
 * ADR 261125-114705, decision 4), each with the one bar it must declare: a
 * person's write the person confirms on the "Confirm it's you" sheet.
 *
 * - `heartbeat.choose_triage_credits` (`account-owner`): using DorkOS credits
 *   for heartbeat checks.
 * - The DorkOS account's held writes (`account-owner`, `cloud-account-capabilities.ts`):
 *   linking, a seat, billing, an export, a deletion and the hosted-space writes.
 * - `mcp.add_global_server`, `mcp.replace_global_server` (`front-door`): what
 *   an MCP server every agent gets runs (DOR-4978).
 * - `connectors.let_agent_back_in`, `connectors.answer_agent_request` (a yes
 *   only), `connectors.start_agent_request_sign_in` (`front-door`, behind the
 *   account-decision caller bar): giving an agent access to a connected app
 *   (DOR-4355, DOR-4978), and `connectors.reverse_access_change`, which gives back
 *   access an agent gave up.
 * - `connectors.apply_reconciliation` (`front-door`, behind the account-decision caller bar,
 *   `tryFirst`): a reviewed grant change that may give more (DOR-4355, DOR-4978).
 *
 * @internal Exported for testing.
 */
export const CONFIRM_FIRST_CAPABILITY_IDS: ReadonlyMap<string, ConfirmFirstBar> = new Map([
  ['heartbeat.choose_triage_credits', 'account-owner'],
  ['mcp.add_global_server', 'front-door'],
  ['mcp.replace_global_server', 'front-door'],
  // Adding a place usage data goes, sending to one more widely, and dorkos.ai again (DOR-5000).
  ['telemetry.add_destination', 'front-door'],
  ['telemetry.update_destination', 'front-door'],
  ['telemetry.set_built_in_destination', 'front-door'],
  // Turning a stored "no" to linking usage data back on (DOR-5723).
  ['telemetry.set_account_link', 'front-door'],
  ['connectors.let_agent_back_in', 'front-door'],
  ['connectors.answer_agent_request', 'front-door'],
  ['connectors.start_agent_request_sign_in', 'front-door'],
  // Applying a reviewed grant change: taking access away tries first, the rest waits (DOR-4355, DOR-4978).
  ['connectors.apply_reconciliation', 'front-door'],
  // Undoing an agent's access change gives the access back (DOR-4355, DOR-4978).
  ['connectors.reverse_access_change', 'front-door'],
  // Letting one agent change issues in an app unasked (DOR-5645): a person's yes, never an agent's.
  ['connectors.allow_agent_writes', 'front-door'],
  // Making a program, and giving one more (DOR-5313, Security t1j round 2).
  ['program.create', 'front-door'],
  ['program.update', 'front-door'],
  // A person's undo of a package update: it changes which code runs here (DOR-4852).
  ['marketplace.revert_update', 'front-door'],
  // Removing a chat connection, and widening a chat route (A1 ruling R6, DOR-4978).
  ['relay.remove_connection', 'front-door'],
  ['relay.widen_binding', 'front-door'],
  // The DorkOS account's held writes (DOR-4978, Security t2d R1): `runAccountWrite`'s hold.
  ...[
    'cloud.start_link_flow',
    'cloud.assign_seat',
    'cloud.open_billing_page',
    'cloud.request_account_export',
    'cloud.request_account_deletion',
    'cloud.start_community',
    'cloud.take_community_claim_link',
    'cloud.keep_community',
    'cloud.restore_community',
  ].map((id): [string, ConfirmFirstBar] => [id, 'account-owner']),
]);

/**
 * Refuse a core capability that makes a narrow declaration it is not listed for.
 *
 * @param capability - The capability being composed.
 * @throws When it declares `cancelWindow`, a `network` mode or `confirmFirst`
 *   without being listed for it, a caller bar it may not ({@link assertCallerBar}), a confirm-first bar other than its listed one, `person-held` or `confirmFirst` on a
 *   capability any agent may call, or `handler-rules` with an MCP surface or the account-owner hold;
 *   or an `http.stepUp` hold it may not declare ({@link assertStepUpHold}), a hold that tries
 *   first with no `when` ({@link assertTryFirst}), the room routes' caller where it may not
 *   ({@link assertRoomCaller}), a split between people and agents it may not declare
 *   ({@link assertCallerSplit}), or a person's calls left unrecorded ({@link assertUnrecorded}).
 */
export function assertNarrowDeclarations(
  capability: Pick<
    CapabilityDefinition,
    | 'id'
    | 'tier'
    | 'cancelWindow'
    | 'network'
    | 'confirmFirst'
    | 'stepUpHold'
    | 'surfaces'
    | 'gateActionId'
    | 'requires'
    | 'roomAuthorAccess'
    | 'callerSplit'
    | 'preflight'
    | 'personCallsUnrecorded'
    | 'tier'
    | 'auditAction'
  >
): void {
  const { id } = capability;
  assertUnrecorded(capability);
  assertCallerBar(capability);
  assertRoomCaller(capability);
  assertTryFirst(capability);
  assertStepUpHold(capability);
  assertGateActionId(capability);
  assertRequires(capability);
  assertExperiment(capability);
  assertRaisedHintsOnly(capability);
  assertCallerSplit(capability);
  if (capability.cancelWindow && !CANCEL_WINDOW_CAPABILITY_IDS.has(id)) {
    throw new Error(`Capability registry: "${id}" may not declare a cancel window.`);
  }
  if (capability.confirmFirst) {
    const bar = CONFIRM_FIRST_CAPABILITY_IDS.get(id);
    if (bar === undefined) {
      throw new Error(`Capability registry: "${id}" may not declare a confirm-first hold.`);
    }
    if (capability.confirmFirst.bar !== bar) {
      throw new Error(`Capability registry: "${id}" must declare the ${bar} confirm-first bar.`);
    }
    if (capability.surfaces.http?.audience !== 'person') {
      throw new Error(
        `Capability registry: "${id}" is confirm-first, so only a person may call it.`
      );
    }
  }
  if (capability.network === undefined) return;
  if (NETWORK_MODE_CAPABILITY_IDS.get(id) !== capability.network) {
    throw new Error(`Capability registry: "${id}" may not run from a sign-in on your network.`);
  }
  if (capability.network === 'person-held' && capability.surfaces.http?.audience !== 'person') {
    throw new Error(`Capability registry: "${id}" is person-held, so only a person may call it.`);
  }
  // handler-rules keeps its network rules over HTTP only, so it has no MCP surface (DOR-4978).
  if (capability.network === 'handler-rules' && capability.surfaces.mcp !== undefined) {
    throw new Error(
      `Capability registry: "${id}" keeps its network rules over HTTP only, so it has no MCP surface.`
    );
  }
  // handler-rules takes no account-owner hold (DOR-4978).
  if (capability.network === 'handler-rules' && capability.confirmFirst?.bar === 'account-owner') {
    throw new Error(
      `Capability registry: "${id}" has the account-owner hold, so it takes no handler-rules mode.`
    );
  }
}

/**
 * Refuse `personCallsUnrecorded` off its closed list, or on anything whose calls a person reading
 * the log would look for: a tier other than `act`, a hold the person confirms, or a tool that kept
 * its audit name.
 *
 * @param capability - The capability being composed.
 * @throws Naming what the declaration may not have.
 */
function assertUnrecorded(
  capability: Pick<
    CapabilityDefinition,
    | 'id'
    | 'personCallsUnrecorded'
    | 'tier'
    | 'auditAction'
    | 'confirmFirst'
    | 'stepUpHold'
    | 'cancelWindow'
  >
): void {
  if (!capability.personCallsUnrecorded) return;
  const { id, confirmFirst, stepUpHold, cancelWindow } = capability;
  if (!UNRECORDED_CAPABILITY_IDS.has(id)) {
    throw new Error(`Capability registry: "${id}" may not leave a person's calls unrecorded.`);
  }
  if (capability.tier !== 'act' || confirmFirst || stepUpHold || cancelWindow) {
    throw new Error(
      `Capability registry: "${id}" leaves a person's calls unrecorded, so it is an act that holds none.`
    );
  }
  if (capability.auditAction !== undefined) {
    throw new Error(`Capability registry: "${id}" kept its audit name, so its calls are recorded.`);
  }
}

/**
 * Refuse a caller bar (`http.callerBar`, DOR-4978) anywhere an agent could
 * reach it or the bar would mean less. The `chat-turn` bar is the one an agent
 * passes, so it has its own rules ({@link assertChatTurnBar}), and so does the
 * `program` bar, the one only a program passes ({@link assertProgramBar}), the
 * `connector-program` bar beside it ({@link assertConnectorProgramBar}), the `place` bar,
 * which anyone at this computer passes ({@link assertPlaceBar}), and the `mini-app` bar, which an
 * agent may pass ({@link assertMiniAppBar}). Every other bar
 * needs `audience: 'person'` (so every list an agent reads shows it closed to
 * agents), and takes no MCP surface and no network mode but `handler-rules`
 * (on the routes `http/hand-routes/network-reach.baseline.json` marks barred,
 * Security t2d) or, behind the account-decision bar, `lowers-power`. It takes a confirm-first hold only behind the `front-door`
 * bar (Security t1j, 2026-11-27): the mount runs the caller bar afresh on the
 * confirming request, refuses a confirm from another kind of caller, and keeps
 * no pass with the hold (`routes/capability-confirm-first.ts`). Never with the
 * `account-owner` hold, which runs its own owner bar in its own words. Each
 * bar names its own fixed words: `account-decision` its `owner_only`
 * sentence, `person` and `this-computer` their person copy, `account-owner` and
 * `person-at-this-computer` their two whole sentences, `front-door` its subject, `local-browser`
 * at most one person sentence, `decision-authority` its one fixed sentence or a subject from the
 * closed list, `package-source` its write; no bar takes another's.
 *
 * @param capability - The capability being composed.
 * @throws Naming what the declaration may not have.
 */
function assertCallerBar(
  capability: Pick<CapabilityDefinition, 'id' | 'tier' | 'network' | 'confirmFirst' | 'surfaces'>
): void {
  const { id, surfaces } = capability;
  const http = surfaces.http;
  const bar = http?.callerBar;
  const fail = (why: string): never => {
    throw new Error(`Capability registry: "${id}" ${why}.`);
  };
  if (http?.ownerOnly !== undefined && bar !== 'account-decision') {
    fail('names an owner sentence but not the account-decision bar');
  }
  if (http?.personCopy !== undefined && !runsPersonBar(bar)) {
    fail('names person bar copy but not the person bar');
  }
  // A `hold` that rechecks the owner on the confirm words that refusal with the same sentences.
  const rechecksOwner = http?.stepUp?.kind === 'hold' && http.stepUp.recheck === 'account-owner';
  if (http?.accountOwnerCopy !== undefined && bar !== 'account-owner' && !rechecksOwner) {
    fail('names account-owner sentences but not the account-owner bar');
  }
  if (http?.personAtThisComputerCopy !== undefined && bar !== 'person-at-this-computer') {
    fail('names person-at-this-computer sentences but not the person-at-this-computer bar');
  }
  if (http?.frontDoorSubject !== undefined && bar !== 'front-door') {
    fail('names a front-door subject but not the front-door bar');
  }
  if (http?.localBrowserPersonOnly !== undefined && bar !== 'local-browser') {
    fail('names a local-browser person sentence but not the local-browser bar');
  }
  const decides = http?.decisionSubject;
  if (decides !== undefined && bar !== 'decision-authority') {
    fail('names a decision subject but not the decision-authority bar');
  }
  if (http?.packageSourceWrite !== undefined && bar !== 'package-source') {
    fail('names a package-source write but not the package-source bar');
  }
  if (http?.placeSentence !== undefined && bar !== 'place') {
    fail('names a place sentence but not the place bar');
  }
  if (http?.connectorProgramDoor !== undefined && bar !== 'connector-program') {
    fail('names a connector-program door but not the connector-program bar');
  }
  if (http?.miniAppDoor !== undefined && bar !== 'mini-app') {
    fail('names a mini app door but not the mini-app bar');
  }
  // A request fact is read only behind a bar, which refuses below the mount (DOR-4978 gap E).
  // `configWrite` and `frontDoorPerCall` are themselves the bar, asked per call, and `configCaller`
  // only tells the settings read's caller about its own connection, so each stands alone on its
  // one capability only.
  const barless = BARLESS_FACT[capability.id];
  if (http?.requestFacts?.some((fact) => fact !== barless) && bar === undefined) {
    fail('reads a request fact, so it declares a caller bar');
  }
  if (http?.requestFacts?.some((fact) => PER_CALL_FACTS.includes(fact) && fact !== barless)) {
    fail('reads a bar asked per call, which belongs to another capability');
  }
  if (bar === undefined) return;
  if (bar === 'chat-turn' || bar === 'agent-shell') return assertChatTurnBar(capability, bar, fail);
  if (bar === 'program') return assertProgramBar(capability, fail);
  if (bar === 'place') return assertPlaceBar(capability, fail);
  if (bar === 'connector-program') return assertConnectorProgramBar(capability, fail);
  if (bar === 'mini-app') return assertMiniAppBar(capability, fail);
  if (http!.audience !== 'person') fail('has a caller bar, so only a person may call it');
  if (bar === 'account-decision' && http!.ownerOnly === undefined) {
    fail('has the account-decision bar, so it names its own sentence');
  }
  if (runsPersonBar(bar) && http!.personCopy === undefined) {
    fail(`has the ${bar} bar, so it names its own copy`);
  }
  if (bar === 'account-owner' && http!.accountOwnerCopy === undefined) {
    fail('has the account-owner bar, so it names its own sentences');
  }
  if (bar === 'person-at-this-computer' && http!.personAtThisComputerCopy === undefined) {
    fail('has the person-at-this-computer bar, so it names its own sentences');
  }
  if (bar === 'front-door' && !FRONT_DOOR_SUBJECTS.some((s) => s === http!.frontDoorSubject)) {
    fail('has the front-door bar, so it names its subject from the closed list');
  }
  if (
    bar === 'package-source' &&
    !PACKAGE_SOURCE_WRITES.some((write) => write === http!.packageSourceWrite)
  ) {
    fail('has the package-source bar, so it names its write from the closed list');
  }
  const personOnly = http!.localBrowserPersonOnly;
  if (personOnly !== undefined && !LOCAL_BROWSER_PERSON_ONLY.some((s) => s === personOnly)) {
    fail('has the local-browser bar, so its person sentence is from the closed list');
  }
  if (decides !== undefined && !DECISION_SUBJECTS.some((s) => s === decides)) {
    fail('has the decision-authority bar, so its subject is from the closed list');
  }
  if (surfaces.mcp !== undefined) fail('has a caller bar, so it has no MCP surface');
  // A hand route behind its bar that answered the network keeps doing so (Security
  // t2d, DOR-4978); the census pins which routes those are. Behind the
  // account-decision bar, `lowers-power` too: a write that only takes a
  // connection's power away, which the mount keeps to the owner's own sign-in
  // from the network (DOR-4977, Security t2d 12-04).
  const lowersBehindOwner = capability.network === 'lowers-power' && bar === 'account-decision';
  if (capability.network !== undefined && capability.network !== 'handler-rules') {
    if (!lowersBehindOwner) fail('has a caller bar, so its only network mode is handler-rules');
  }
  if (capability.confirmFirst !== undefined && capability.confirmFirst.bar !== 'front-door') {
    fail('has a caller bar, so its confirm-first hold takes the front-door bar');
  }
}

/**
 * The `chat-turn` bar (DOR-3040, Security t1j) admits only a chat's own live
 * turn, so it takes nothing that would let anyone else in or make it mean
 * less: no person-only audience or hint, no MCP surface (the in-session tools
 * already know their chat), no network mode, and no confirm-first hold, which
 * carries a person's bar of its own. Another bar's own words are refused by
 * {@link assertCallerBar} before this runs. The `agent-shell` bar (DOR-5645) is the same bar
 * for a command in the turn's shell, so it takes the same rules.
 *
 * @param capability - The capability being composed, declaring the bar.
 * @param bar - Which of the two bars it declares.
 * @param fail - Throws naming what the declaration may not have.
 */
function assertChatTurnBar(
  capability: Pick<CapabilityDefinition, 'network' | 'confirmFirst' | 'surfaces'>,
  bar: 'chat-turn' | 'agent-shell',
  fail: (why: string) => never
): void {
  const { surfaces } = capability;
  const has = `has the ${bar} bar, so it`;
  if (surfaces.http!.audience !== undefined) fail(`${has} has no audience`);
  if (surfaces.http!.agentsUse !== undefined) fail(`${has} names no hint`);
  if (surfaces.mcp !== undefined) fail(`${has} has no MCP surface`);
  // The shell's door is its own HTTP path only: no CLI verb beside it (DOR-5645).
  if (bar === 'agent-shell' && surfaces.cli !== undefined) fail(`${has} has no CLI verb`);
  if (capability.network !== undefined) fail(`${has} has no network mode`);
  if (capability.confirmFirst !== undefined) fail(`${has} has no confirm-first hold`);
}

/**
 * The `program` bar (DOR-5463, Security t1j) admits only a program by its own
 * verified key, read from `context.caller`, so it takes nothing that would let
 * anyone else in or put a second bar beside it: no person-only audience or
 * hint (a person's bar), no MCP surface (the outside MCP server names no
 * program yet), no network mode (the mount's `not_from_network` holds), and no
 * confirm-first hold, which carries a person's bar of its own. Another bar's
 * own words are refused by {@link assertCallerBar} before this runs.
 *
 * @param capability - The capability being composed, declaring the bar.
 * @param fail - Throws naming what the declaration may not have.
 */
function assertProgramBar(
  capability: Pick<CapabilityDefinition, 'network' | 'confirmFirst' | 'surfaces'>,
  fail: (why: string) => never
): void {
  const { surfaces } = capability;
  if (surfaces.http!.audience !== undefined) fail('has the program bar, so it has no audience');
  if (surfaces.http!.agentsUse !== undefined) fail('has the program bar, so it names no hint');
  if (surfaces.mcp !== undefined) fail('has the program bar, so it has no MCP surface');
  if (capability.network !== undefined) fail('has the program bar, so it has no network mode');
  if (capability.confirmFirst !== undefined) {
    fail('has the program bar, so it has no confirm-first hold');
  }
}

/**
 * The `place` bar (DOR-4978) asks only where the caller is, so a person, an agent and a program at
 * this computer all pass it. It proves nobody's authority, so it takes nothing that would let it be
 * read as proof of a person, or let anyone elsewhere in: no person-only audience or hint, no MCP
 * surface (a tool call names no place), no network mode, and no hold, which is a person's yes. It
 * names its sentence from the closed list. Another bar's own words are refused by
 * {@link assertCallerBar} before this runs.
 *
 * @param capability - The capability being composed, declaring the bar.
 * @param fail - Throws naming what the declaration may not have.
 */
function assertPlaceBar(
  capability: Pick<CapabilityDefinition, 'network' | 'confirmFirst' | 'surfaces'>,
  fail: (why: string) => never
): void {
  const http = capability.surfaces.http!;
  if (!PLACE_SENTENCES.some((sentence) => sentence === http.placeSentence)) {
    fail('has the place bar, so it names its sentence from the closed list');
  }
  if (http.audience !== undefined) fail('has the place bar, so it has no audience');
  if (http.agentsUse !== undefined) fail('has the place bar, so it names no hint');
  if (capability.surfaces.mcp !== undefined) fail('has the place bar, so it has no MCP surface');
  if (capability.network !== undefined) fail('has the place bar, so it has no network mode');
  if (capability.confirmFirst !== undefined || http.stepUp !== undefined) {
    fail('has the place bar, so it has no confirm-it’s-you hold');
  }
}

/**
 * The `connector-program` bar admits only a program by its own verified key, at the connector doors
 * made for one, so like the `program` bar it takes nothing that would let anyone else in or put a
 * second bar beside it: no person-only audience or hint, no MCP surface, no network mode and no
 * hold of either kind. It names its door from the closed list, and only reads declare it: a write a
 * program may make is a decision of its own.
 *
 * @param capability - The capability being composed, declaring the bar.
 * @param fail - Throws naming what the declaration may not have.
 */
function assertConnectorProgramBar(
  capability: Pick<CapabilityDefinition, 'tier' | 'network' | 'confirmFirst' | 'surfaces'>,
  fail: (why: string) => never
): void {
  const http = capability.surfaces.http!;
  const has = 'has the connector-program bar, so it';
  if (!CONNECTOR_PROGRAM_DOORS.some((door) => door === http.connectorProgramDoor)) {
    fail(`${has} names its door from the closed list`);
  }
  if (http.method !== 'get' || capability.tier !== 'observe') fail(`${has} is a read`);
  if (http.audience !== undefined) fail(`${has} has no audience`);
  if (http.agentsUse !== undefined) fail(`${has} names no hint`);
  if (capability.surfaces.mcp !== undefined) fail(`${has} has no MCP surface`);
  if (capability.network !== undefined) fail(`${has} has no network mode`);
  if (capability.confirmFirst !== undefined || http.stepUp !== undefined)
    fail(`${has} has no hold`);
}
