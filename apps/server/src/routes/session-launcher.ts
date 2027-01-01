/**
 * Who is choosing where a chat runs over HTTP, and the ceiling their launch
 * carries (DOR-3644). Its own module so `sessions.ts` stays under its size
 * limit.
 *
 * @module routes/session-launcher
 */
import type { TurnPermissionBound, TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { withKeyRecord } from '@dorkos/shared/permission-semantics';
import type { RequestFacts } from '../http/request-facts.js';
import { isPersonTurn } from '../lib/caller-authority.js';
import { readCallerPrincipal } from '../lib/caller-principal.js';
import { LOWEST_LEVEL, programTurnOf } from '../lib/program-reach/program-reach.js';
import { networkTurnCeiling } from '../services/core/auth/sessions/network-turn-ceiling.js';
import { markedBoundOf } from '../services/core/turn-power/chat-row/chat-key-limit.js';
import { carriedHoldOf } from '../services/core/turn-power/turn-levels.js';
import type { MeshCore } from '@dorkos/mesh';
import { problemBody } from '@dorkos/http-kit';
import type { LaunchChangeAction } from '@dorkos/shared/computer-records';
import type { Problem } from '@dorkos/shared/problem';
import { boundaryRefusal } from '../lib/route-utils.js';
import { DEFAULT_CWD } from '../lib/resolve-root.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import { liveSessionCwd } from '../services/core/agent-identity/session-agent.js';
import { homeOf, resolveAgentHome } from '../services/core/agent-identity/agent-home.js';
import { auditRefusedLaunch } from '../services/session/launch/launch-audit.js';
import { getDirectChats } from '../services/rooms/direct-chat/index.js';
import { unprovenDirectChatBound } from './room-post-bound.js';
import {
  launchedByOf,
  launchPlaceRefusal,
  type LaunchPlaceRefusal,
  type SessionLauncher,
} from '../services/session/launch/launch-caller.js';

/**
 * The caller, as the launch place rule reads it: a program (one of the
 * person's API keys, in every posture, spec `send-to-an-agent` §6.2), the
 * person's own turn ({@link isPersonTurn}), an agent whose token verified and
 * is live, or anything else. A key is asked before the person, so with login
 * off a key is its program, never the person; a key that names no program is
 * nobody. A revoked or expired token names nobody here, so dropping a
 * credential never reaches further than having none.
 *
 * @param facts - The request's facts.
 */
export function sessionLauncherOf(facts: RequestFacts): SessionLauncher {
  const principal = readCallerPrincipal(facts);
  if (principal.kind === 'program') return { kind: 'program', keyId: principal.keyId };
  if (isPersonTurn(facts) && facts.user?.credential !== 'api-key') return { kind: 'person' };
  const identity = facts.agentIdentity;
  if (identity && !identity.inactive) return { kind: 'agent', agentPath: identity.agentPath };
  return { kind: 'unidentified' };
}

/**
 * The ceiling and marks a message's turn carries, as the spread a launch takes:
 * the network hold on this request (DOR-3037), and for an agent the marks its own
 * running turns carry, so a marked turn cannot launder them through the API the
 * way `session_start` already cannot (DOR-3644 control 4). Every bound holds.
 * An agent's network hold rides as a mark, never a ceiling (DOR-3561). An agent's
 * turn hands on the limit of the API key whose work it does (`markedBoundOf`).
 * A program's turn runs at its own level as a bound, marked as outside words
 * unless its owner trusted them; an unidentified caller's runs at the lowest
 * level, marked (spec `send-to-an-agent` §12.1, DOR-5325).
 *
 * @param launcher - Who is posting.
 * @param facts - The request's facts.
 */
export function launcherTurnCeiling(
  launcher: SessionLauncher,
  facts: RequestFacts
): { permissionCeiling?: TurnPermissionCeiling; carriedMarks?: { outsider: true } } {
  const agentPath = launcher.kind === 'agent' ? launcher.agentPath : undefined;
  const caller = callerBoundOf(launcher);
  const carried =
    agentPath !== undefined
      ? carriedHoldOf(undefined, agentPath)
      : caller?.marked
        ? { carriedMarks: { outsider: true as const } }
        : {};
  const bounds = [
    networkTurnCeiling(facts).permissionCeiling,
    agentPath !== undefined
      ? markedBoundOf(undefined, agentPath, facts.agentIdentity?.chatId)
      : caller?.bound,
  ].flatMap((ceiling): readonly TurnPermissionBound[] =>
    ceiling === undefined ? [] : Array.isArray(ceiling) ? ceiling : [ceiling as TurnPermissionBound]
  );
  if (bounds.length === 0) return carried;
  return { permissionCeiling: bounds.length === 1 ? bounds[0]! : bounds, ...carried };
}

/**
 * The bound and mark a program or an unidentified caller's turn carries, or
 * `undefined` for the person and an agent, whose rules are their own.
 *
 * @param launcher - Who is posting.
 */
function callerBoundOf(
  launcher: SessionLauncher
): { readonly bound: TurnPermissionBound; readonly marked: boolean } | undefined {
  if (launcher.kind === 'program') {
    const { bound, marked } = programTurnOf(launcher.keyId);
    return { bound: withKeyRecord(bound), marked };
  }
  if (launcher.kind === 'unidentified') {
    return { bound: withKeyRecord(LOWEST_LEVEL), marked: true };
  }
  return undefined;
}

/** The refusal for a change to a waiting message from an agent turn under limits. */
const LIMITED_TURN_QUEUE_EDIT_MESSAGE =
  'A turn under limits can’t change a waiting message. Send a new message instead.';

/** The refusal for a change to a waiting message from a key, or a caller DorkOS cannot name. */
const OTHER_CALLER_QUEUE_EDIT_MESSAGE =
  'Only the person or the chat’s own agent can change a waiting message. Send a new message instead.';

/**
 * Why a caller may not change a message waiting in a chat right now, or `null`
 * when it may (DOR-5039). A waiting message runs with the limits it was queued
 * with, while a send carries its sender's limits ({@link launcherTurnCeiling}).
 * So a caller whose turns carry limits may not reword, move or remove one: it
 * sends a new message, which carries them. That is an agent under limits, and
 * always a program's key, whatever its level, and an unidentified caller.
 * Moving and removing are held too, because they change what runs in the
 * person's name and when. A person is never refused here.
 *
 * @param facts - The request's facts.
 */
export function limitedTurnQueueRefusal(facts: RequestFacts): string | null {
  const launcher = sessionLauncherOf(facts);
  if (launcher.kind === 'person') return null;
  if (launcher.kind !== 'agent') return OTHER_CALLER_QUEUE_EDIT_MESSAGE;
  const limits = launcherTurnCeiling(launcher, facts);
  return limits.permissionCeiling !== undefined || limits.carriedMarks
    ? LIMITED_TURN_QUEUE_EDIT_MESSAGE
    : null;
}

/**
 * What `POST /:id/messages` hands the launch service about its caller: who
 * chose the place, and the ceiling the turn carries. The route names the
 * origin itself, at the call. A message into a Direct chat's own session that
 * doesn't prove the owner is held to the stranger's bound too, exactly as a room
 * post into that chat is (DOR-3088, `unprovenDirectChatBound`).
 *
 * @param facts - The request's facts.
 * @param sessionId - The session the message is for, to tell whether it is a Direct chat's own.
 */
export function httpLaunchOf(
  facts: RequestFacts,
  sessionId?: string
): {
  launcher: SessionLauncher;
  permissionCeiling?: TurnPermissionCeiling;
  carriedMarks?: { outsider: true };
} {
  const launcher = sessionLauncherOf(facts);
  const turn = launcherTurnCeiling(launcher, facts);
  const directChat = sessionId !== undefined && getDirectChats()?.forSession(sessionId) != null;
  const unproven = directChat ? unprovenDirectChatBound(facts, launcher.kind) : undefined;
  const existing = turn.permissionCeiling;
  const bounds: readonly TurnPermissionBound[] =
    existing === undefined
      ? []
      : Array.isArray(existing)
        ? existing
        : [existing as TurnPermissionBound];
  // A network hold already holds a turn to this bound (DOR-5070): never record it twice.
  if (!unproven || bounds.includes(unproven)) return { launcher, ...turn };
  return { launcher, ...turn, permissionCeiling: bounds.length ? [...bounds, unproven] : unproven };
}

/**
 * Where a fork that names no folder runs (DOR-4060): a verified agent's own
 * folder, never the server's default, which is often the person's home folder.
 * Anyone else keeps the default, and the place rule then decides.
 *
 * @param launcher - Who is forking.
 * @param fallback - The server's default folder.
 */
function forkDefaultCwd(launcher: SessionLauncher, fallback: string): string {
  return launcher.kind === 'agent' ? launcher.agentPath : fallback;
}

/**
 * Why this caller may not fork a chat into `cwd`, as the problem to answer, or
 * `undefined` when it may: outside the boundary, or a place the caller may not
 * run a chat, by the same rule a new chat's folder meets (the fork runs there).
 *
 * @param launcher - Who is forking.
 * @param meshCore - Mesh, which lists the registered homes.
 * @param cwd - Where the fork would run.
 * @param sessionId - The chat being forked, for the audit record.
 * @param defaulted - True when the request named no folder.
 */
async function forkPlaceRefusal(
  launcher: SessionLauncher,
  meshCore: Pick<MeshCore, 'listWithPaths'> | undefined,
  cwd: string,
  sessionId: string,
  defaulted = false
): Promise<Problem | undefined> {
  const outside = await boundaryRefusal(cwd, { allowDorkHome: true });
  if (outside) return outside;
  const place = launchPlaceRefusal(meshCore, launcher, { cwd, defaulted });
  if (!place) return undefined;
  auditRefusedLaunch(sessionId, place, launchedByOf(meshCore, launcher), { cwd }, 'session.fork');
  return placeProblem(place);
}

/**
 * The place rule's refusal as the problem a message answers with: a protected
 * folder keeps its own code, so a caller can tell it to name another one.
 *
 * @param refusal - Why the place rule refused.
 */
export function placeProblem(refusal: LaunchPlaceRefusal): Problem {
  return refusal.code === 'PROTECTED_FOLDER'
    ? problemBody('protected_folder', { detail: refusal.message })
    : problemBody('desk_not_own', { detail: refusal.message, status: 403 });
}

/**
 * The folder a chat stands in, read from every source that knows one: the
 * runtime binding's recorded folder, a runtime running it now, then a
 * registered runtime's own store (which also answers to an id a chat no longer
 * goes by, such as a renamed chat's old id). `undefined` when none knows it.
 * The one reader for both the chat place rule here and the relay's
 * (`relay-chat-place.ts`, DOR-5201).
 *
 * @param sessionId - The chat.
 */
export function chatFolderOf(sessionId: string): string | undefined {
  const known = runtimeRegistry.getNativeSessionCwd?.(sessionId) ?? liveSessionCwd(sessionId);
  if (known) return known;
  for (const runtime of runtimeRegistry.listRuntimes()) {
    const cwd = runtime.getSessionCwd?.(sessionId);
    if (cwd !== undefined) return cwd;
  }
  return undefined;
}

/**
 * Whether a binding names this chat's runtime, read as the sessions route reads
 * it (`resolveChatPlace`). A lookup that fails counts as unbound, so the
 * chat's folder meets every check a new chat's does.
 *
 * @param sessionId - The chat.
 */
async function isBoundChat(sessionId: string): Promise<boolean> {
  return runtimeRegistry
    .resolveSessionRuntime(sessionId, { allowUnbound: true })
    .then((resolved) => resolved.bound)
    .catch(() => false);
}

/**
 * Why this caller may not touch a message waiting in this chat, or `null` when
 * it may: the same place rule a new message meets, asked of the chat's
 * recorded agent (else its folder's agent) and, when known, its folder
 * (DOR-3644 S1, DOR-5035). A verified agent's relay message into a chat asks it
 * too (`relay-chat-place.ts`, DOR-5200).
 *
 * @param facts - The request's facts.
 * @param meshCore - Mesh, which lists the registered homes.
 * @param sessionId - The chat.
 * @param action - What a refusal is recorded as; a queue change unless said otherwise.
 * @param named - The folder the request itself names, asked first, as a message's is.
 */
export async function chatPlaceRefusal(
  facts: RequestFacts,
  meshCore: Pick<MeshCore, 'listWithPaths'> | undefined,
  sessionId: string,
  action: LaunchChangeAction = 'session.queue',
  named?: string
): Promise<LaunchPlaceRefusal | null> {
  const launcher = sessionLauncherOf(facts);
  if (launcher.kind === 'person') return null;
  if (named !== undefined) {
    const place = { cwd: named };
    const refusal = launchPlaceRefusal(meshCore, launcher, place);
    if (refusal) {
      auditRefusedLaunch(sessionId, refusal, launchedByOf(meshCore, launcher), place, action);
      return refusal;
    }
  }
  // An unreadable record names an agent nobody can be: refuse, never guess.
  const recorded = await runtimeRegistry
    .getSessionAgentPath(sessionId)
    .catch(() => 'unreadable' as const);
  const cwd = chatFolderOf(sessionId);
  // A chat bound without an agent is its folder's agent's. A folder the resolver
  // refuses, or no folder known, names nobody: refused like an unreadable record (DOR-5035).
  const folder = recorded === null && cwd ? resolveAgentHome(cwd) : undefined;
  const owner =
    recorded !== null
      ? recorded
      : folder === undefined || folder.kind === 'refused'
        ? 'unreadable'
        : (homeOf(folder) ?? null);
  // A chat nothing binds yet, known only by its folder (a runtime's own store, a
  // renamed chat's old id), is asked what the sessions route asks of an unbound
  // id: no chat agent, so its folder meets the rule a new chat's does (DOR-5201).
  // A bound chat that names nobody meets that rule too (`launchPlaceRefusal`, DOR-5235).
  const chatAgent = owner === null && !(await isBoundChat(sessionId)) ? undefined : owner;
  const place = { ...(chatAgent !== undefined ? { chatAgent } : {}), ...(cwd ? { cwd } : {}) };
  const refusal = launchPlaceRefusal(meshCore, launcher, place);
  if (refusal) {
    auditRefusedLaunch(sessionId, refusal, launchedByOf(meshCore, launcher), place, action);
  }
  return refusal;
}

/**
 * Where a fork runs, and why it may not, as `sessions.fork` answers it: the folder
 * the request names, else (DOR-4060) a verified agent's own folder, else the
 * server's default, and the place rule's problem document when it refuses.
 *
 * @param launcher - Who is forking ({@link sessionLauncherOf}).
 * @param named - The folder the request names, if any.
 * @param meshCore - Mesh, which lists the registered homes.
 * @param sessionId - The chat being forked.
 */
export async function forkPlace(
  launcher: SessionLauncher,
  named: string | undefined,
  meshCore: Pick<MeshCore, 'listWithPaths'> | undefined,
  sessionId: string
): Promise<{ cwd: string; refused?: Problem }> {
  const cwd = named ?? forkDefaultCwd(launcher, DEFAULT_CWD);
  const refused = await forkPlaceRefusal(launcher, meshCore, cwd, sessionId, named === undefined);
  return refused ? { cwd, refused } : { cwd };
}
