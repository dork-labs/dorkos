import { validateBoundaryOrDorkHome } from '../../../lib/boundary.js';
/**
 * Start (or feed) a session from one message: the path every "send this
 * message to that session" surface walks, lifted out of
 * `POST /api/sessions/:id/messages` so a second caller does not have to copy it.
 *
 * It does, in order: verify the caller-named agent against Mesh, bind a managed
 * workspace or resolve the session's directory, choose and persist the runtime
 * (the first message wins), gate the billing-account hint, and hand the message
 * to the dispatcher inside a correlation scope. It answers with the dispatcher's
 * result, or with a typed refusal the caller turns into its own error shape.
 *
 * HTTP concerns stay with the route: parsing the body, the client id header,
 * status codes and the `202` body. Power does not live here either: the caller
 * names what it is with a {@link TurnOrigin}, and `permissionSeedForOrigin`
 * decides what that is worth.
 *
 * @module services/session/launch/launch-session
 */
import { noteNonBeatMessage } from '../../heartbeats/beat-turns.js';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { MeshCore } from '@dorkos/mesh';
import type { MessageOpts, TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import type { SendMessageRequest } from '@dorkos/shared/schemas';
import { newDispatchId } from '../../../lib/identity/dispatch-id.js';
import { sanitizeWorkspaceKey } from '@dorkos/shared/workspace';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import type { PersonChatBinding } from '../../core/runtime-seam/person-draft-settings.js';
import type { FreshDmBirth } from '../chat-messages/sending/chat-message-birth.js';
import { homeOf, readHomeManifest } from '@dorkos/shared/agent-facts';
import { sessionAgentFacts } from '../turn-port/agent-facts.js';
import { reportUsageEvent } from '../../core/usage-reporter.js';
import { recordDispatchEnd, recordDispatchStart } from '../../observability/dispatch-buffers.js';
import { fullChatOf, getWorkspaceManager, workspaceGateFor } from '../../workspace/index.js';
import type { RoomSessionPlacePort } from '../../workspace/room-session-place.js';
import { DEFAULT_CWD } from '../../../lib/resolve-root.js';
import { logError, logger } from '../../../lib/logger.js';
import { runInDispatch } from '../../../lib/dispatch-context.js';
import {
  dispatchMessage,
  type DispatchMessageOpts,
  type MessageDispatchResult,
} from '../message-dispatcher.js';
import { getOrCreateProjector } from '../session-state-projector.js';
import { persistenceModeFor } from '../projector-persistence.js';
import { claudeCodeFacts } from '../resolution/claude-code-facts.js';
import type { TurnOrigin } from '../origin/turn-origin.js';
import type {
  AccountNotAllowedError,
  LaunchAccountResolution,
} from '../../core/usage/account-eligibility.js';
import { agentPause } from '../../mesh/pause/agent-pause.js';
import { isChatClientId } from '@dorkos/shared/chat-client-id';
import { agentLaunchCapMessage, claimCappedLaunch, isAgentLaunchCapFull } from './launch-cap.js';
import {
  launchedByOf,
  launchPlaceRefusal,
  type LaunchPlace,
  type LaunchPlaceRefusalCode,
  type SessionLauncher,
} from './launch-caller.js';
import { auditLaunched, auditRefusedLaunch } from './launch-audit.js';
import {
  PACKAGE_COMMAND_UNAVAILABLE,
  acceptPersonPackageCommand,
  personTypedIt,
} from '../package-commands/package-command-turn.js';
import { PACKAGE_COMMAND_MESSAGE } from './turn-not-started.js';
import { launchBindingSourceArgs, resolveChatPlace } from './resolve-chat-place.js';
import { registeredChatAgentPath } from './verify-chat-agent.js';
import { recordedAgentOf, sessionToolWarnings } from './session-tool-warnings.js';
import type { SessionLaunchWarning } from '@dorkos/shared/schemas';

/** What {@link dispatchSessionMessage} needs to start or feed one session. */
export interface DispatchSessionMessageOpts {
  /** The session the message is for, as the caller named it. */
  sessionId: string;
  /** The parsed message request: the same fields `POST /:id/messages` accepts. */
  request: SendMessageRequest;
  /** The client the message came from; it keys the session's write lock. */
  clientId: string;
  /** Mesh, when it is running. A caller-named `agentPath` is checked against it. */
  meshCore: MeshCore | undefined;
  /** The room binding port, so a room's conversation resumes in the room's directory. */
  roomSessionPlace: RoomSessionPlacePort | undefined;
  /**
   * What is starting this session. Required, never defaulted: it is what decides
   * the power a new session row is born with (DOR-2105).
   */
  origin: TurnOrigin;
  /** Exact source prepared by the person-authenticated route for an acknowledged chat. */
  personChatSource?: PersonChatBinding;
  /** The original receipt for a direct chat newly reserved by its sender. */
  freshDmBirth?: FreshDmBirth;
  /**
   * Fires once, when the detached turn this message started (or joined the
   * queue for) ends. Called after the dispatch buffer records the end.
   * `refusal` says why, when the runtime refused it before the agent saw it.
   */
  onSettled?: (outcome: 'ok' | 'failed', refusal?: string) => void;
  /**
   * Count this launch against {@link agentLaunchMaxLive}: a session nobody
   * typed into (an agent's `session_start`, an automatic carry-over) holds one
   * slot from dispatch until its turn settles, and a launch that finds every
   * slot taken answers {@link LaunchCapFull} before anything is written. Only
   * the turn port's computer face sets it (spec `turns-survive-restarts` §3.9).
   */
  countsTowardLaunchCap?: boolean;
  /**
   * Nobody is watching THIS turn (an automatic carry-over), so it runs like a
   * timer-fired schedule: an approval card does not hold it, and an ask raised
   * in it is refused rather than waited on. Per turn, never stored on the
   * session: a person's next message there asks and holds as usual.
   */
  unattended?: boolean;
  /**
   * Who asked, for a new workspace a `workspaceKey` names (DOR-2335): a person
   * at this machine is shown one that brings anything and makes it over HTTP;
   * anyone else gets an approval card, remembered across turns. Absent means
   * not a person, so every launcher that does not say (an agent's
   * `session_start`, an automatic carry-over) gets the card.
   */
  workspaceCaller?: { trusted: boolean; requestedBy?: string };
  /**
   * The id the message is accepted under, when the caller minted it before
   * dispatching. Passed straight through; see `DispatchMessageOpts.messageId`.
   */
  messageId?: string;
  /**
   * The run the turn port saved for this message, and whether its words stay
   * at their source rather than in the queue. Passed straight through; see
   * `DispatchMessageOpts.runId` and `DispatchMessageOpts.wordsAtSource`.
   */
  runId?: string;
  wordsAtSource?: true;
  /**
   * The loosest level this first turn may run at. Passed straight through;
   * `MessageOpts.permissionCeiling` is the authority on what it means. Sent by
   * `session_start` when the calling turn read an outsider's words, so the new
   * session's turn is recorded as one that did (spec `trusted-by-default-flip`
   * §4.7).
   */
  permissionCeiling?: TurnPermissionCeiling;
  /** The ceiling is a continuation's hold; see `MessageOpts.continuationHold`. */
  continuationHold?: true;
  /** A mark carried on from the caller's turn. Passed straight through; see `MessageOpts.carriedMarks`. */
  carriedMarks?: MessageOpts['carriedMarks'];
  /**
   * Who chose where this chat runs, when a caller did (DOR-3644): the person,
   * an agent, or a caller DorkOS cannot name. Anyone but the person is held to
   * {@link launchPlaceRefusal} before anything is written. Absent for a launch
   * the server places itself (a schedule, a beat, a carry-over).
   */
  launcher?: SessionLauncher;
  /**
   * What a turn-port run carries beside its words: its system prompt's
   * standing brief, the model and effort its caller resolved, a task's own
   * level and approved rules (T12), a relay delivery's own level (T13), and an
   * approval's verdict (T7, its wake). Passed straight through; see `DispatchMessageOpts`.
   */
  turnOptions?: Pick<
    DispatchMessageOpts,
    | 'systemPromptAppend'
    | 'settings'
    | 'taskTurn'
    | 'relayTurn'
    | 'approvalVerdict'
    | 'protectedTurn'
  >;
}

export {
  AGENT_LAUNCH_CAP_SETTING,
  AGENT_LAUNCH_MAX_LIVE,
  agentLaunchCapMessage,
  agentLaunchMaxLive,
  isAgentLaunchCapFull,
} from './launch-cap.js';

/**
 * Why {@link dispatchSessionMessage} started nothing, with the sentence the
 * route answers.
 *
 * - `INVALID_AGENT_PATH`, `UNKNOWN_RUNTIME` — the request named something that
 *   does not exist (`400`).
 * - `ROOM_SESSION_MOVED` — a room conversation its runtime keeps inside the
 *   room's files, from before room turns moved home (`409`).
 * - `DESK_NOT_OWN` — the turn would stand inside a room's files, or a room's
 *   agent would stand in a folder that is not its own (`409`); or, with
 *   `launcherRefused`, the caller may not run a chat there (`403`, DOR-3644).
 * - `ACCOUNT_NOT_ALLOWED` — the account this new session would run on may not
 *   work in its folder's project, whoever picked it (`409
 *   account_not_allowed_here`, spec `flow-multiproject` §8.4).
 * - `AGENT_PAUSED` — the agent this message is for is paused everywhere, so no
 *   turn starts and nothing is queued (`409`, spec `audit-trail` PR5). The app
 *   offers Resume; the message is not kept for later.
 */
export interface SessionLaunchRefusal {
  /** Which check refused the launch. */
  refused:
    | 'INVALID_AGENT_PATH'
    | 'UNKNOWN_RUNTIME'
    | 'ROOM_SESSION_MOVED'
    | 'DESK_NOT_OWN'
    | 'ACCOUNT_NOT_ALLOWED'
    | 'AGENT_PAUSED'
    | typeof PACKAGE_COMMAND_UNAVAILABLE;
  /** The sentence a caller shows as-is. */
  message: string;
  /** With `AGENT_PAUSED`: the paused agent's mesh id, so the app can resume it. */
  agentId?: string;
  /** With `ACCOUNT_NOT_ALLOWED`: the refusal, with its project and account. */
  accountError?: AccountNotAllowedError;
  /** With `DESK_NOT_OWN`: the caller's own place rule refused it, and which part. */
  launcherRefused?: LaunchPlaceRefusalCode;
}

/**
 * A capped launch found {@link agentLaunchMaxLive} turns already live, so
 * nothing started (§3.5). Not a refusal any caller shows: only the turn port's
 * computer face sets `countsTowardLaunchCap`, and it reads this as `capFull`,
 * which admission turns into a wait for a slot.
 */
export interface LaunchCapFull {
  capFull: true;
  /** Why, for the log. */
  message: string;
}

/** The dispatcher's result for a message that went through, or why none did. */
export type DispatchSessionMessageResult =
  (MessageDispatchResult & { warnings?: SessionLaunchWarning[] }) | SessionLaunchRefusal;

/**
 * Whether a launch was refused before anything started.
 *
 * @param result - What {@link dispatchSessionMessage} answered.
 */
export function isSessionLaunchRefusal(
  result: DispatchSessionMessageResult | LaunchCapFull
): result is SessionLaunchRefusal {
  return 'refused' in result;
}

/**
 * Choose the runtime type for a newly-created session.
 *
 * Priority: explicit `body.runtime` hint > agent-manifest `runtime` field
 * (read from the HOME the verified agent path or the cwd resolves to — never
 * from a `.dork/` a worktree or checkout carries, spec `agent-home-desk` I1) >
 * server default runtime type.
 *
 * Subsequent `POST /:id/messages` calls for the same `sessionId` do NOT
 * re-run this — `persistSessionRuntime` is first-write-wins, so the row
 * set by the first call is authoritative.
 *
 * The runtime is chosen FIRST because the other two execution defaults hang off
 * it: which model and effort a new session starts with is a per-runtime question
 * (`services/session/resolution/resolve-session-defaults.ts`), answered against the runtime
 * this returns, and seeded onto the same first write.
 *
 * Exported for `session_start`, which has to know the runtime BEFORE it
 * dispatches: whether the account it was handed means anything, and which
 * runtime's settings row takes its model and mode, both hang off it.
 *
 * @param opts - The caller's explicit hint, and the agent path or cwd whose
 *   home may name a runtime.
 * @returns The runtime type to bind the new session to.
 */
export async function resolveRuntimeTypeForNewSession(opts: {
  runtimeHint?: string;
  agentPath?: string;
  cwd?: string;
}): Promise<string> {
  const placement = runtimeRegistry.computerRuntimeForAgentPath(opts.agentPath ?? opts.cwd ?? '');
  if (placement) {
    if (opts.runtimeHint && opts.runtimeHint !== placement)
      throw new Error('COMPUTER_RUNTIME_MISMATCH');
    return placement;
  }
  if (opts.runtimeHint) return opts.runtimeHint;

  // Look for an agent manifest in the home the agentPath or cwd resolves to;
  // a folder that is no agent's home reads nothing. Fall back silently when no
  // manifest exists or the read fails — a missing manifest is not an error on
  // the hot path.
  const manifestDir = homeOf(sessionAgentFacts().home(opts.agentPath ?? opts.cwd));
  if (manifestDir) {
    try {
      const manifest = await readHomeManifest(manifestDir);
      // The manifest names a runtime PREFERENCE — honor it only when that
      // runtime is registered in this process. Unlike the explicit body hint
      // (which 400s when unknown), an unregistered manifest runtime soft-falls
      // back to the default: the test-mode server (DORKOS_TEST_RUNTIME=true)
      // registers ONLY 'test-mode' while every manifest on disk says
      // 'claude-code' (the AgentRuntime enum has no test-mode member), so
      // without this guard no agent-seeded session can ever start there.
      // A runtime the agent itself changed waits for a person (DOR-3068 M3).
      const runtime = claudeCodeFacts().runtimeUnlessHeld(manifest, manifestDir);
      if (manifest?.runtime && !runtime) {
        logger.warn('[POST /messages] manifest runtime is held; using default', {
          manifestDir,
          defaultRuntime: runtimeRegistry.getDefaultType(),
        });
      }
      if (runtime) {
        if (runtimeRegistry.has(runtime)) return runtime;
        logger.info('[POST /messages] manifest runtime not registered; using default', {
          manifestRuntime: runtime,
          defaultRuntime: runtimeRegistry.getDefaultType(),
          manifestDir,
        });
      }
    } catch {
      // Fall through to default
    }
  }

  return runtimeRegistry.getDefaultType();
}

/**
 * Accept one message for a session: bind it on first contact, then hand the
 * message to the dispatcher, which starts the turn now or queues it.
 *
 * Resolves once the dispatcher knows the canonical session id; the turn itself
 * runs detached and reports through the session's event stream.
 *
 * @param opts - The session, the parsed request, and who is starting it.
 * @returns The dispatcher's result, or a {@link SessionLaunchRefusal} when the
 *   launch was refused (nothing was started or written).
 */
export function dispatchSessionMessage(
  opts: DispatchSessionMessageOpts & { countsTowardLaunchCap?: false }
): Promise<DispatchSessionMessageResult>;
export function dispatchSessionMessage(
  opts: DispatchSessionMessageOpts
): Promise<DispatchSessionMessageResult | LaunchCapFull>;
export async function dispatchSessionMessage(
  opts: DispatchSessionMessageOpts
): Promise<DispatchSessionMessageResult | LaunchCapFull> {
  // A message that is not a beat's, into a chat a beat is running in, makes
  // that turn somebody's own (spec `heartbeats` §7.2).
  if (opts.origin.kind !== 'heartbeat') noteNonBeatMessage(opts.sessionId);
  if (!opts.countsTowardLaunchCap) return launchSessionMessage(opts);
  // Taken before any await, so two launches racing for the last slot cannot
  // both get it.
  if (isAgentLaunchCapFull()) {
    return { capFull: true, message: agentLaunchCapMessage() };
  }
  const release = claimCappedLaunch();
  try {
    const result = await launchSessionMessage({
      ...opts,
      onSettled: (outcome, refusal) => {
        release();
        opts.onSettled?.(outcome, refusal);
      },
    });
    // Nothing is running for a launch that was refused or not accepted.
    if (isSessionLaunchRefusal(result) || !result.accepted) release();
    return result;
  } catch (err) {
    release();
    throw err;
  }
}

/** A runtime that can say which account a new session would launch on (Claude Code). */
interface LaunchAccountAware {
  checkLaunchAccount(
    sessionId: string,
    projectDir: string,
    hintId?: string
  ): Promise<LaunchAccountResolution>;
  /** Whether the session has already settled on an account. */
  hasSettledAccount?(sessionId: string, projectDir: string): Promise<boolean>;
}

/**
 * Whether a session that is already bound has still not settled on an
 * account, so the person's pick on this send can still decide it. True only
 * when the runtime can say so; any doubt keeps the hint ignored.
 */
async function accountStillOpen(opts: {
  sessionId: string;
  runtimeType: string;
  cwd: string;
}): Promise<boolean> {
  try {
    const runtime = runtimeRegistry.get(opts.runtimeType);
    if (!isLaunchAccountAware(runtime) || !runtime.hasSettledAccount) return false;
    return !(await runtime.hasSettledAccount(opts.sessionId, opts.cwd));
  } catch {
    return false;
  }
}

function isLaunchAccountAware(runtime: unknown): runtime is LaunchAccountAware {
  return (
    typeof runtime === 'object' &&
    runtime !== null &&
    typeof (runtime as LaunchAccountAware).checkLaunchAccount === 'function'
  );
}

/**
 * The account refusal for a session about to launch, or null. Only a runtime
 * with accounts is asked, and only for a session no binding write has named
 * yet; a failed read never refuses (the turn's own ladder still judges).
 */
async function refusedLaunchAccount(opts: {
  sessionId: string;
  runtimeType: string;
  cwd: string;
  hintId: string | undefined;
}): Promise<AccountNotAllowedError | null> {
  try {
    const runtime = runtimeRegistry.get(opts.runtimeType);
    if (!isLaunchAccountAware(runtime)) return null;
    if ((await runtimeRegistry.resolveSessionRuntime(opts.sessionId, { allowUnbound: true })).bound)
      return null;
    const launch = await runtime.checkLaunchAccount(opts.sessionId, opts.cwd, opts.hintId);
    return launch.ok ? null : launch.error;
  } catch (err) {
    logger.warn('[POST /messages] could not check the launch account', {
      sessionId: opts.sessionId,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

async function launchSessionMessage(
  opts: DispatchSessionMessageOpts
): Promise<DispatchSessionMessageResult> {
  const { sessionId, clientId, meshCore, roomSessionPlace, onSettled, unattended } = opts;
  // An agent's launch is bound with who chose its place (DOR-3644); the
  // caller's origin is otherwise passed on untouched.
  const launchedBy = opts.launcher ? launchedByOf(meshCore, opts.launcher) : undefined;
  const origin: TurnOrigin =
    opts.origin.kind === 'agent-launch' && launchedBy !== undefined
      ? { ...opts.origin, launchedBy }
      : opts.origin;
  const messageId = opts.messageId ?? randomUUID();
  const {
    content,
    cwd,
    context,
    runtime: runtimeHint,
    account: accountHintRaw,
    agentPath,
    workspaceKey,
    workspaceProvider,
    seedContext,
    disposition,
  } = opts.request;

  // **Whoever chose the folder chose who the turn runs as** (DOR-3644), so a
  // caller other than the person is held to its own place first, on what the
  // request names, before a workspace is made or a folder resolved from it.
  // A workspace is made from `cwd`, else the default folder, so that is asked too.
  const namedCwd = cwd ?? (workspaceKey ? DEFAULT_CWD : undefined);
  const named = refusedPlace(opts, {
    ...(namedCwd !== undefined ? { cwd: namedCwd, defaulted: cwd === undefined } : {}),
    ...(agentPath !== undefined ? { agentPath } : {}),
  });
  if (named) return named;

  // `agentPath` is durable ownership provenance, not an ordinary cwd hint. A
  // caller may name it only when Mesh currently knows that registered agent
  // directory, and it is recorded in Mesh's own spelling (a symlinked spelling
  // of the same folder is the same agent, DOR-5117). This keeps the first-write
  // session binding authoritative without letting client metadata manufacture
  // an agent owner.
  const agentRegistration = {
    registeredAgentPaths: () => meshCore?.listWithPaths().map((agent) => agent.projectPath),
  };
  let verifiedAgentPath: string | undefined;
  if (agentPath !== undefined) {
    verifiedAgentPath = registeredChatAgentPath(agentPath, agentRegistration);
    if (verifiedAgentPath === undefined) {
      return {
        refused: 'INVALID_AGENT_PATH',
        message: 'Choose a registered agent before starting this chat',
      };
    }
  }
  // An agent's own chat is recorded as its own, as `session_start` records it;
  // every turn of a recorded chat then carries that agent (see `forAgent`
  // below). A chat with no recorded agent is not pinned (R3, still open).
  if (verifiedAgentPath === undefined && opts.launcher?.kind === 'agent') {
    verifiedAgentPath = registeredChatAgentPath(opts.launcher.agentPath, agentRegistration);
  }

  // Opt-in workspace binding (DOR-84). When a workspaceKey is supplied, the
  // server provisions-or-reuses the managed workspace from the source repo
  // (`cwd`) and runs the turn with `cwd = workspace.path` + its port block.
  // Additive + resilient: with no key (or a disabled/failing manager) the turn
  // proceeds with the original cwd, byte-for-byte unchanged.
  const resolvedChatPlace = await resolveChatPlace({
    sessionId,
    ...(cwd !== undefined ? { cwd } : {}),
    ...(verifiedAgentPath !== undefined ? { agentPath: verifiedAgentPath } : {}),
    roomSessionPlace,
    workspaceKeyed: Boolean(workspaceKey),
  });
  if ('refusal' in resolvedChatPlace) {
    return {
      refused: resolvedChatPlace.refusal.code,
      message: resolvedChatPlace.refusal.message,
    };
  }
  let effectiveCwd = resolvedChatPlace.cwd;
  const existing = resolvedChatPlace.session;
  const sourceArgs = launchBindingSourceArgs(
    resolvedChatPlace,
    verifiedAgentPath,
    opts.personChatSource,
    opts.freshDmBirth
  );
  // A room-bound session's agent and grants, when the room answered for it
  // (spec `agent-home-desk` §5.7): the turn carries the room's agent as
  // `forAgent` and the same folder grants a room turn carries.
  const roomPlace = {
    ...(resolvedChatPlace.forAgent !== undefined ? { forAgent: resolvedChatPlace.forAgent } : {}),
    ...(resolvedChatPlace.additionalDirectories !== undefined
      ? { additionalDirectories: resolvedChatPlace.additionalDirectories }
      : {}),
  };
  if (workspaceKey && !existing?.bound) {
    try {
      const source = effectiveCwd ?? DEFAULT_CWD;
      const projectKey = sanitizeWorkspaceKey(path.basename(source));
      // A new workspace is shown before anything runs there (DOR-2335). A turn
      // cannot wait on a review, so one that needs it is skipped below and the
      // turn runs where it would have: a person makes it through
      // `POST /api/workspaces`, and an agent's card is remembered, so a later
      // turn after the person approved gets the workspace.
      const workspace = await getWorkspaceManager().ensure(
        { projectKey, key: workspaceKey, source, provider: workspaceProvider },
        workspaceGateFor({
          trusted: opts.workspaceCaller?.trusted ?? false,
          name: `${projectKey}/${sanitizeWorkspaceKey(workspaceKey)}`,
          carriesToken: false,
          ...(opts.workspaceCaller?.requestedBy && {
            requestedBy: opts.workspaceCaller.requestedBy,
          }),
          // A chat set to Full autonomy has no limits (DOR-3343): see `fullChatOf`.
          fullChat: fullChatOf(sessionId),
          // Made for this chat: the work graph records it opened the worktree (DOR-5265).
          chatId: sessionId,
        })
      );
      effectiveCwd = workspace.path;
      logger.info('[POST /messages] bound to workspace', {
        sessionId,
        workspaceKey,
        path: workspace.path,
      });
    } catch (err) {
      logger.warn('[POST /messages] workspace binding skipped', {
        sessionId,
        workspaceKey,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // **No turn stands in a room's files** (spec `agent-home-desk` I3), whichever
  // way it got there: a body `cwd` naming a room's folder, a session with no
  // room binding, anything. Asked before the session is bound, so a refused
  // launch writes nothing — and nothing that runs in a turn's folder (the
  // per-turn git status, a hook, the agent's shell) ever runs in one.
  if (effectiveCwd !== undefined && sessionAgentFacts().insideRoomsDir(effectiveCwd)) {
    return {
      refused: 'DESK_NOT_OWN',
      message:
        // No path: this sentence reaches a problem's `detail`, which never carries one.
        "This chat's folder is inside a room's files, which is never where an agent works. " +
        "Start it in the agent's own folder instead.",
    };
  }

  // A chat runs as the agent it was started for, every turn (DOR-2863,
  // DOR-3644 M1): its tools act as that agent and never as the person, and a
  // folder that later comes to read as ANOTHER agent's (a forged worktree
  // pointer, a swapped link) names nobody rather than that agent, because
  // `resolveAgentHome` refuses a folder that is not the turn's agent's. A
  // room's own answer, when there is one, stands. A bound chat's agent is its
  // record, never a later message's claim: a per-message `agentPath` names the
  // owner only on the send that binds it.
  const recordedAgent = existing?.bound ? await recordedAgentOf(sessionId) : verifiedAgentPath;
  const forAgent = roomPlace.forAgent ?? recordedAgent ?? undefined;

  // And again where the turn really stands, and as whom: an existing chat
  // keeps its own folder and agent whatever the message names, so another
  // agent's chat is refused here rather than run as that agent.
  const resolvedPlace = refusedPlace(opts, {
    cwd: effectiveCwd ?? DEFAULT_CWD,
    defaulted: effectiveCwd === undefined,
    chatAgent: roomPlace.forAgent ?? (existing?.bound ? recordedAgent : undefined),
  });
  if (resolvedPlace) return resolvedPlace;

  // **A paused agent starts no turn** (spec `audit-trail` PR5). Asked of the
  // same folder and agent the turn itself would carry, the way the hold at the
  // runtime seam asks, and before anything is bound or queued: a refused
  // message is not kept to run later.
  const paused = agentPause()?.pausedAgentOfTurn({
    cwd: effectiveCwd,
    ...(forAgent !== undefined ? { forAgent } : {}),
  });
  // A person typing, here or from the web through the session relay.
  const personTyped = origin.kind === 'interactive' || origin.kind === 'session-relay';
  // Chat messages have a durable queue row: let the dispatcher keep it under
  // the pause. Every other launch retains the refusal before any work starts.
  if (paused && !(origin.kind === 'chat-message' && isChatClientId(clientId))) {
    agentPause()?.recordHeld(paused, {
      via: personTyped ? 'message' : 'turn',
      sessionId,
    });
    return { refused: 'AGENT_PAUSED', message: `${paused.name} is paused.`, agentId: paused.id };
  }

  if (personTyped) await validateBoundaryOrDorkHome(effectiveCwd ?? DEFAULT_CWD);

  // First-message binding: choose + persist the runtime BEFORE resolving.
  // `persistSessionRuntime` binds a session that has none — including one whose
  // row a pre-launch settings change already created — and leaves an
  // already-bound session completely alone, so a later call passing a different
  // (or no) hint changes nothing. The first message wins.
  const runtimeType = existing?.bound
    ? existing.runtime.type
    : await resolveRuntimeTypeForNewSession({
        runtimeHint,
        agentPath: verifiedAgentPath,
        cwd,
      });
  if (!runtimeRegistry.has(runtimeType)) {
    return { refused: 'UNKNOWN_RUNTIME', message: `Unknown runtime: ${runtimeType}` };
  }

  // **The account rule, before anything is bound** (spec `flow-multiproject`
  // §8.4, invariant 6). A session that has not launched yet is about to pick
  // an account: the person's own pick (checked like any other, D7), the
  // agent's, or a default. One that may not work in this folder's project is
  // refused here, with the plain sentence, so nothing is written and the next
  // send may still pick another account. Asked only of an unbound session:
  // once one has launched, its account is a fact nothing moves.
  const accountRefusal = await refusedLaunchAccount({
    sessionId,
    runtimeType,
    cwd: effectiveCwd ?? DEFAULT_CWD,
    hintId: accountHintRaw,
  });
  if (accountRefusal) {
    return {
      refused: 'ACCOUNT_NOT_ALLOWED',
      message: accountRefusal.message,
      accountError: accountRefusal,
    };
  }

  const packageCommand = await acceptPersonPackageCommand(
    () => runtimeRegistry.get(runtimeType),
    personTypedIt(opts.launcher?.kind, origin.kind, resolvedChatPlace.forAgent),
    effectiveCwd,
    opts.request
  );
  if (packageCommand === 'unavailable') {
    return { refused: PACKAGE_COMMAND_UNAVAILABLE, message: PACKAGE_COMMAND_MESSAGE };
  }
  // The registry seeds this session's model, effort and trust stop from the
  // server defaults if this call is what BINDS it — see `resolveSessionDefaults`
  // — filling only what nobody chose, and re-checking a mode chosen before the
  // runtime was known against what this one declares. Nothing is written for a
  // session that is already bound, so a running conversation keeps whatever it
  // is running with.
  //
  // The caller's `origin` is passed through untouched: which power it unlocks is
  // `permissionSeedForOrigin`'s decision, never this module's (DOR-2105).
  const isNewSession = await runtimeRegistry.persistSessionRuntime(
    sessionId,
    runtimeType,
    origin,
    verifiedAgentPath,
    ...sourceArgs
  );
  if (isNewSession && launchedBy !== undefined) {
    auditLaunched(sessionId, effectiveCwd ?? DEFAULT_CWD, launchedBy);
  }
  // Fire the anonymous `session_created` usage event exactly once, on the write
  // that binds the session (no-op unless usage telemetry is on).
  if (isNewSession)
    reportUsageEvent({ event: 'session_created', properties: { runtime: runtimeType } });

  // The billing-account launch hint, on exactly the `runtime` hint's lifecycle
  // (ADR 260821-205323, mirroring ADR-0255). It is honored only on the send that
  // CREATED this session, and only for claude-code — after launch the account is
  // a fact on disk that nothing can move (ADR 260801-204127), and no other
  // runtime has accounts at all. Anything else is ignored out loud rather than
  // silently, because the person who picked it believed it would apply.
  //
  // Whether the id NAMES a registered account is deliberately not asked here:
  // the resolver falls through an unknown id to the next rung so a launch never
  // fails over a billing setting, and a 400 here would be exactly that failure.
  //
  // One exception keeps the rule's intent: a session whose first turn never
  // launched (a DorkOS credits turn refused for want of a token) has no account
  // on disk yet, so "Use your own sign-in" on that refusal is still a pick for
  // the launch that has not happened.
  let accountHint: string | undefined;
  if (accountHintRaw !== undefined) {
    const open =
      runtimeType === 'claude-code' &&
      (isNewSession ||
        (await accountStillOpen({ sessionId, runtimeType, cwd: effectiveCwd ?? DEFAULT_CWD })));
    if (open) {
      accountHint = accountHintRaw;
    } else {
      logger.warn('[POST /messages] ignoring account hint', {
        sessionId,
        account: accountHintRaw,
        runtime: runtimeType,
        reason: isNewSession ? 'runtime has no accounts' : 'session already launched',
      });
    }
  }

  const runtime = await runtimeRegistry.resolveForSession(sessionId, { allowUnbound: true });

  // One id for this whole dispatch, minted BEFORE the trigger so the line that
  // announces it already carries it and a reader can start there.
  const dispatchId = newDispatchId();
  logger.info('[POST /messages] trigger', { sessionId, contentLength: content.length, dispatchId });
  recordDispatchStart({ dispatchId, origin: 'session', sessionId });

  // The POST body's cwd is operator-chosen and authoritative — overwrite any
  // earlier stamp from a subscribe-path default (an /events connect without
  // ?cwd falls back to the workspace root, which would otherwise pin this
  // session's liveness to the wrong agent first-writer-wins).
  // Persist the completed-turn stream (DOR-189) so it survives a server
  // restart: everything for a log-backed runtime, and for the rest the narrow
  // record its own transcript cannot answer for — including the permission
  // decisions this turn was gated on. Enabling here — before the turn is fed —
  // guarantees the turn_end flush regardless of whether an /events subscribe
  // has already minted (and persistence-enabled) the projector.
  const projector = getOrCreateProjector(sessionId, effectiveCwd, {
    persist: persistenceModeFor(runtime.getCapabilities()),
  });
  if (effectiveCwd !== undefined) projector.cwd = effectiveCwd;

  // Trigger the detached turn. The projector is keyed by the client-facing id
  // (stable across the new-session remap, since the projector registry and
  // `/events` both resolve by it); the canonical id is captured for the body.
  //
  // **The scope wraps `dispatchMessage`, and that placement is the whole phase.**
  // The dispatcher CONSTRUCTS the detached generator chain and then awaits only
  // the canonical-id race, so entering the dispatch here binds the context to
  // the chain itself — an async generator created inside an ALS scope keeps
  // that scope for its whole life. The turn therefore stays correlated long
  // after this `await` resolves and the 202 has been sent (ADR-0264's `void
  // turn;`). A scope placed around the awaited race INSIDE the dispatcher would
  // expire at the 202 and correlate nothing; see
  // `routes/__tests__/sessions-dispatch-correlation.test.ts`, which fails if it
  // moves.
  // Known before the turn starts, so its `started` fact carries them (DOR-5232).
  const tools = { cwd: effectiveCwd ?? DEFAULT_CWD, sessionId, agentPath: forAgent };
  const { warnings } = await sessionToolWarnings(runtimeType, runtime, tools);
  const result = await runInDispatch({ dispatchId, origin: 'session' }, () =>
    dispatchMessage({
      turnStarter: personTyped
        ? 'person'
        : origin.kind === 'chat-message'
          ? 'agent-message'
          : 'agent',
      origin,
      sessionId,
      clientId,
      content,
      messageId,
      ...(opts.runId !== undefined ? { runId: opts.runId } : {}),
      ...(opts.wordsAtSource ? { wordsAtSource: true as const } : {}),
      ...(warnings ? { launchWarnings: warnings } : {}),
      cwd: effectiveCwd,
      context,
      ...(packageCommand ? { packageCommand } : {}),
      // Background this turn's opener attached to it. It rides the neutral
      // context bag, never `content`: the prompt stays the person's message
      // byte for byte, and the seed is stripped from every rendered transcript.
      ...(seedContext ? { seedContext } : {}),
      // Only ever set on the session-creating claude-code send (see above).
      ...(accountHint ? { accountHint } : {}),
      // A room-bound session resumed here is its room's agent, standing at home
      // with the room's folders granted — never refreshed (§6.1): that is a
      // room turn's own launch step.
      ...(forAgent !== undefined ? { forAgent } : {}),
      ...(roomPlace.additionalDirectories !== undefined
        ? { additionalDirectories: roomPlace.additionalDirectories }
        : {}),
      // Absent means `queue`, which is also what every disposition resolves to
      // until the native rungs land (P4). The receipt says which it was.
      ...(disposition ? { disposition } : {}),
      ...(unattended ? { unattended: true } : {}),
      ...(opts.permissionCeiling !== undefined
        ? { permissionCeiling: opts.permissionCeiling }
        : {}),
      ...(opts.continuationHold ? { continuationHold: true as const } : {}),
      ...(opts.carriedMarks?.outsider === true
        ? { carriedMarks: { outsider: true as const } }
        : {}),
      ...opts.turnOptions,
      projector,
      runtime,
      onError: (err) => {
        logger.warn('[POST /messages] detached turn error', {
          sessionId,
          ...logError(err),
        });
      },
      // The 202 has long since gone out by the time this fires. It is the only
      // moment the server learns how a detached turn ended, which is exactly
      // what the debug buffer is asked for during an incident.
      onSettled: (outcome, refusal) => {
        recordDispatchEnd(dispatchId, outcome === 'failed' ? 'failed' : 'answered');
        onSettled?.(outcome, refusal);
      },
    })
  );

  if (result.queued) {
    logger.info('[POST /messages] queued behind the running turn', {
      sessionId,
      dispatchId,
      messageId: result.outcome.messageId,
      queuePosition: result.queuePosition,
    });
  }

  return { ...result, ...(warnings ? { warnings } : {}) };
}

/** @internal Exported for testing only. */
export { resolveRuntimeTypeForNewSession as _resolveRuntimeTypeForNewSession };

/**
 * The refusal for a launch whose caller may not run a chat at this place, or
 * `null` when it may (or no caller chose the place). Recorded in the audit log.
 *
 * @param opts - The launch, for its caller, Mesh and session.
 * @param place - Where it would run.
 */
function refusedPlace(
  opts: DispatchSessionMessageOpts,
  place: LaunchPlace
): SessionLaunchRefusal | null {
  if (!opts.launcher) return null;
  const refusal = launchPlaceRefusal(opts.meshCore, opts.launcher, place);
  if (!refusal) return null;
  auditRefusedLaunch(opts.sessionId, refusal, launchedByOf(opts.meshCore, opts.launcher), place);
  return { refused: 'DESK_NOT_OWN', message: refusal.message, launcherRefused: refusal.code };
}
