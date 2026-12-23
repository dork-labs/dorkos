/**
 * The three reads this computer answers for the space side (spec
 * `turns-survive-restarts` §3.4.1, T17c): `launchFacts`, `folderMayHoldTurns`
 * and `chatBusy`. Each is plain data, answered at once and in process. They
 * are the resolver's own functions, called here so that a space-side file asks
 * the computer and never imports the resolver.
 *
 * Beside them, the computer face's two refusals for a watcher's wake (spec
 * `one-wake-and-watchers` §5.3, {@link watcherWakeRefusal}): whether the chat
 * is bound here and its launch origin may be woken are this computer's facts,
 * so the space side never reads them. Either refusal cancels the run with its
 * reason; the wake store reads that off the run and ends the registration.
 *
 * @module services/session/turn-port/launch-reads
 */
import type { PermissionModeId } from '@dorkos/shared/types';
import type { TurnPermissionLevel } from '@dorkos/shared/agent-runtime';
import { levelOfMode } from '@dorkos/shared/permission-semantics';
import type { AgentExecutionDefaults } from '@dorkos/shared/agent-execution-defaults';
import {
  WAKEABLE_ORIGINS,
  WAKE_ONLY_ORIGINS,
  type TurnStartRequest,
} from '@dorkos/shared/turn-port';
import type {
  ComputerLaunchReads,
  FolderAnswer,
  LaunchChatFacts,
  LaunchFacts,
  LaunchFactsQuestion,
} from '@dorkos/shared/turn-launch-facts';
import type { RuntimeRegistry } from '../../core/runtime-registry.js';
import type { RoomSessionPlacePort } from '../../workspace/room-session-place.js';
import { isProtectedLaunchFolder } from '../launch/launch-caller.js';
import {
  heldChatPlace,
  resolveChatPlace,
  type ResolveChatPlaceDeps,
} from '../launch/resolve-chat-place.js';
import { chooseRuntimeForNewSession } from '../launch/launch-runtime.js';
import { recordedAgentOf } from '../launch/session-tool-warnings.js';
import { isTurnInFlight } from '../message-dispatcher/turn-probes.js';
import { logger } from '../../../lib/logger.js';
import {
  readAgentExecutionDefaults,
  resolveUnattendedDefaultStop,
  resolveUnattendedPermissionMode,
  resolveUnattendedSessionDefaults,
} from '../resolution/resolve-session-defaults.js';

/** The parts of the runtime registry the reads use; startup hands in the live one. */
export type LaunchRegistry = Pick<
  RuntimeRegistry,
  | 'computerRuntimeForAgentPath'
  | 'getAllCapabilities'
  | 'getDefaultType'
  | 'getSessionBindings'
  | 'getSessionLaunchOrigin'
  | 'has'
  | 'resolveForSession'
  | 'resolveSessionRuntime'
>;

/** What the reads need from this computer; startup wires the room port. */
export interface LaunchReadsDeps {
  /** This computer's runtimes: what is registered, what each declares, what a chat is bound to. */
  registry: LaunchRegistry;
  /** The room binding port, read at call time. */
  roomSessionPlace: () => RoomSessionPlacePort | undefined;
  /** Seams for place resolution, for a test. */
  placeDeps?: Partial<ResolveChatPlaceDeps>;
}

/**
 * The runtime a turn of an agent would run on here: the one it is placed on, the
 * manifest's when this computer has it, else the default (the rule of
 * `runtimes/shared/resolve-agent-runtime-type.ts`, which session code cannot import).
 */
function agentRuntimeOf(
  registry: LaunchRegistry,
  agent: string,
  declared: string | undefined
): string {
  const placed = registry.computerRuntimeForAgentPath(agent);
  if (placed) return placed;
  if (declared && registry.has(declared)) return declared;
  if (declared) {
    logger.warn(
      `[runtimes] '${agent}' runs on '${declared}', which this server did not start; its turns will be answered by '${registry.getDefaultType()}' instead.`
    );
  }
  return registry.getDefaultType();
}

/** The runtime a question settles on. */
function settleRuntime(
  question: LaunchFactsQuestion,
  defaults: AgentExecutionDefaults | undefined,
  chatBound: { type: string; bound: boolean } | undefined,
  registry: LaunchRegistry
): string | Promise<string> {
  if (question.runtime !== undefined) return question.runtime;
  if (chatBound?.bound) return chatBound.type;
  if (question.newChat !== undefined) {
    return chooseRuntimeForNewSession(
      {
        ...(question.agent !== undefined ? { agentPath: question.agent } : {}),
        ...(question.newChat.folder !== undefined ? { cwd: question.newChat.folder } : {}),
      },
      registry
    );
  }
  if (question.agent === undefined) return registry.getDefaultType();
  return agentRuntimeOf(registry, question.agent, defaults?.runtime);
}

/** What is remembered about a chat, and the place its caller asked for. */
async function chatFactsOf(
  chat: string,
  question: LaunchFactsQuestion,
  bound: boolean,
  deps: LaunchReadsDeps
): Promise<LaunchChatFacts> {
  const recorded = (await recordedAgentOf(chat)) ?? undefined;
  const facts: LaunchChatFacts = { bound, ...(recorded !== undefined ? { agent: recorded } : {}) };
  const ask = question.place;
  if (ask?.kind === 'held') {
    const held = await heldChatPlace(chat, deps.placeDeps);
    if (held) facts.held = held;
  } else if (ask?.kind === 'resolve') {
    const place = await resolveChatPlace(
      {
        sessionId: chat,
        ...(ask.folder !== undefined ? { cwd: ask.folder } : {}),
        ...(ask.agent !== undefined ? { agentPath: ask.agent } : {}),
        ...(deps.roomSessionPlace() !== undefined
          ? { roomSessionPlace: deps.roomSessionPlace() }
          : {}),
      },
      deps.placeDeps
    );
    facts.place =
      'refusal' in place
        ? { refusal: { code: place.refusal.code, message: place.refusal.message } }
        : {
            ...(place.cwd !== undefined ? { cwd: place.cwd } : {}),
            ...(place.forAgent !== undefined ? { forAgent: place.forAgent } : {}),
            ...(place.additionalDirectories !== undefined
              ? { additionalDirectories: place.additionalDirectories }
              : {}),
          };
  }
  return facts;
}

/**
 * What a turn would start with on this computer, for an agent, a chat, a named
 * runtime, or any mix (the half page's `launchFacts`).
 *
 * @param question - What to settle; every key is optional.
 * @param deps - The room port and test seams.
 * @public Staged for W15 (DOR-5163, specs/space-computer-contract step table, "new child:
 *   turn.start"): kept for the computer side's answer over the wire. Remove the tag when W15
 *   uses it.
 */
export async function answerLaunchFacts(
  question: LaunchFactsQuestion,
  deps: LaunchReadsDeps
): Promise<LaunchFacts> {
  const chatRuntime =
    question.chat !== undefined
      ? await deps.registry.resolveSessionRuntime(question.chat)
      : undefined;
  const defaults =
    question.agentDefaults ??
    (question.agent !== undefined ? await readAgentExecutionDefaults(question.agent) : undefined);
  const runtime = await settleRuntime(question, defaults, chatRuntime, deps.registry);
  const registered = deps.registry.getAllCapabilities();
  const runtimeKnown = Object.hasOwn(registered, runtime);
  const capabilities = runtimeKnown ? registered[runtime] : undefined;
  const agent = defaults?.filesAndCommands ? { filesAndCommands: defaults.filesAndCommands } : {};
  const asked = defaults?.filesAndCommands ? { agent } : {};
  const stop = resolveUnattendedDefaultStop({
    configSection: capabilities?.settings.configSection ?? null,
    ...asked,
  });
  // A runtime whose profile cannot be read as modes has no mode and no level; the
  // model and effort below do not depend on it.
  let mode: PermissionModeId | undefined;
  let modeLevel: TurnPermissionLevel | undefined;
  let level: TurnPermissionLevel | undefined;
  try {
    mode = resolveUnattendedPermissionMode({ capabilities, ...asked });
    const declared = capabilities?.permissionModes;
    modeLevel = declared ? levelOfMode(declared, mode) : undefined;
    level = declared ? levelOfMode(declared, mode ?? declared.default) : undefined;
  } catch {
    mode = modeLevel = level = undefined;
  }
  const ladder = await resolveUnattendedSessionDefaults({
    runtimeType: runtime,
    ...(capabilities ? { declared: capabilities.settings } : {}),
    ...(defaults ? { agent: defaults } : {}),
  });
  return {
    runtime,
    runtimeKnown,
    runtimesReady: Object.keys(registered).length > 0,
    stop,
    ...(mode !== undefined ? { mode } : {}),
    ...(modeLevel !== undefined ? { modeLevel } : {}),
    ...(level !== undefined ? { level } : {}),
    ...(ladder.model !== undefined ? { model: ladder.model } : {}),
    ...(ladder.effort !== undefined ? { effort: ladder.effort } : {}),
    ...(question.chat !== undefined && chatRuntime !== undefined
      ? { chat: await chatFactsOf(question.chat, question, chatRuntime.bound, deps) }
      : {}),
  };
}

/**
 * Whether a folder may hold turns on this computer (the half page's
 * `folderMayHoldTurns`): `no` for a protected folder, `yes` otherwise. A Mac
 * decides at once, so it never answers `decided-at-start`.
 *
 * @param folder - The folder.
 * @param agentFolder - The calling agent's own home, when known.
 * @public Staged for W15 (DOR-5163, specs/space-computer-contract step table, "new child:
 *   turn.start"): kept for the computer side's answer over the wire. Remove the tag when W15
 *   uses it.
 */
export function answerFolderMayHoldTurns(folder: string, agentFolder?: string): FolderAnswer {
  return isProtectedLaunchFolder(folder, agentFolder) ? 'no' : 'yes';
}

/**
 * Whether anything at all is running in a chat on this computer (the half
 * page's `chatBusy`), by every authority that knows: the dispatcher's slot, the
 * runtime's lock, and an open turn in the chat's projector, so a turn with no
 * run, such as a summary, counts. Rejects when it cannot be read.
 *
 * @param chat - The chat, by any id it has held.
 * @param registry - This computer's runtimes.
 * @public Staged for W15 (DOR-5163, specs/space-computer-contract step table, "new child:
 *   turn.start"): kept for the computer side's answer over the wire. Remove the tag when W15
 *   uses it.
 */
export async function answerChatBusy(chat: string, registry: LaunchRegistry): Promise<boolean> {
  return isTurnInFlight(chat, await registry.resolveForSession(chat));
}

/**
 * The three reads as a computer face carries them, over this computer's runtimes.
 *
 * @param deps - The runtimes and the room port the reads use.
 */
export function launchReadsOf(
  deps: Pick<LaunchReadsDeps, 'registry' | 'roomSessionPlace'>
): Required<ComputerLaunchReads> {
  return {
    launchFacts: (question) => answerLaunchFacts(question, deps),
    folderMayHoldTurns: answerFolderMayHoldTurns,
    chatBusy: (chat) => answerChatBusy(chat, deps.registry),
  };
}

/** The registry reads the check uses: a chat's binding and its launch origin. */
export type WatcherReachRegistry = Pick<
  LaunchRegistry,
  'getSessionBindings' | 'getSessionLaunchOrigin'
>;

/**
 * Why this computer refuses a watcher's wake, or `undefined` when it takes it
 * (and for every other origin): `chat_not_found` for a chat no runtime is bound
 * to, `chat_not_reachable` for one whose launch origin is not in
 * `WAKEABLE_ORIGINS` (the list a watch's `register` meets). Without the
 * registry nothing can be proven, so it refuses: a wake may never open a chat.
 * Synchronous on purpose: the computer face awaits nothing between admission's
 * cap check and the launch path's claim of a slot.
 *
 * @param request - The start the space face handed over.
 * @param registry - This computer's runtimes, when startup handed them in.
 */
export function watcherWakeRefusal(
  request: Pick<TurnStartRequest, 'origin' | 'sessionId'>,
  registry: WatcherReachRegistry | undefined
): 'chat_not_found' | 'chat_not_reachable' | undefined {
  if (request.origin.kind !== 'watcher-wake') return undefined;
  if (!registry) return 'chat_not_found';
  const binding = registry.getSessionBindings([request.sessionId]).get(request.sessionId);
  if (binding === undefined) return 'chat_not_found';
  const origin = registry.getSessionLaunchOrigin(request.sessionId);
  return origin !== null && WAKEABLE_ORIGINS.has(origin) ? undefined : 'chat_not_reachable';
}

/**
 * The ask stop's level, Default's on every runtime that declares one: it asks
 * before it edits a file or runs a command. A plain level on purpose, never the
 * `'runtime-default'` hold: a stranger's hold is set aside in a chat set to
 * Full (DOR-3394, `ownLevelBounds`), and this bound must hold there too, so a
 * chat set to Full reads as not Full for a wake and its asks reach a person.
 */
const ASK_STOP_LEVEL: TurnPermissionLevel = { asks: 'always', reach: 'edit' };

/** What a watcher's wake into a scheduled run's chat or an agent's direct chat runs under. */
export interface WakeOnlyBounds {
  /** Nobody attends it: a held action answers at once and waits for a person. */
  unattended: true;
  /** No looser than the ask stop, kept even in a chat set to Full, so no mode approves by itself. */
  permissionCeiling: TurnPermissionLevel;
}

/**
 * The bounds a watcher's wake carries into a chat only a wake may reach
 * (`WAKE_ONLY_ORIGINS`: a scheduled run's chat and an agent's direct chat,
 * spec `one-wake-and-watchers` §4.6, O14), or `undefined` for every other
 * start. Security's three rules for these chats: the turn runs at the stricter
 * of the chat's own ceiling and the mark's bound (the ask stop is added to the
 * chat's own level and the mark, never put in their place); it counts against
 * the agent's turn limits like any wake (it is no person's); and nobody
 * attends it, so its held actions wait for a person and none is approved by a
 * mode. Read after `watcherWakeRefusal` took the start.
 *
 * @param request - The start the space face handed over.
 * @param registry - This computer's runtimes, when startup handed them in.
 */
export function wakeOnlyBounds(
  request: Pick<TurnStartRequest, 'origin' | 'sessionId'>,
  registry: Pick<WatcherReachRegistry, 'getSessionLaunchOrigin'> | undefined
): WakeOnlyBounds | undefined {
  if (request.origin.kind !== 'watcher-wake' || !registry) return undefined;
  const origin = registry.getSessionLaunchOrigin(request.sessionId);
  return origin !== null && WAKE_ONLY_ORIGINS.has(origin)
    ? { unattended: true, permissionCeiling: ASK_STOP_LEVEL }
    : undefined;
}
