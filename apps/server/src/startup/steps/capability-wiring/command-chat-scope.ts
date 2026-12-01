/**
 * The folder a person's own chat lists and runs installed package commands
 * for (DOR-4440): resolved as its first Send would resolve it, never from a
 * folder the request names. Read by the commands capability's reader
 * (`runtime-menu-reader.ts`) and by the Send route's pre-check
 * ({@link packageCommandMayRun}), so the two doors cannot disagree.
 *
 * Who is asking reaches it as yes/no answers ({@link CommandScopeCaller}),
 * built by the hand route from its request facts and by the capability from
 * the mount's (ADR 261125-114705, amendment 15). Only a caller that clears the
 * agent bar gets a folder. On a chat that already has a runtime, a caller who
 * fails the first-Send bar gets the list without installed commands; only a
 * chat with no runtime yet answers the first Send's own refusal.
 *
 * @module startup/steps/capability-wiring/command-chat-scope
 */
import type { MeshCore } from '@dorkos/mesh';
import type { AgentRuntime } from '@dorkos/shared/agent-runtime';
import type { SendMessageRequest } from '@dorkos/shared/schemas';
import { validateBoundaryOrDorkHome } from '../../../lib/boundary.js';
import type { RequestFacts } from '../../../http/request-facts.js';
import { clearsTheAgentBar } from '../../../lib/caller-authority.js';
import {
  firstSendBar,
  firstSendBarAnswersOf,
  firstSendBarRefusal,
  type FirstSendBarWord,
  type PersonRefusal,
} from '../../../lib/http/person-bar.js';
import {
  observePersonChat,
  PERSON_BAR,
  preparePersonChat,
  sessionLocationOwnerId,
} from '../../../routes/session-person-birth.js';
import { isInsideRoomsDir } from '../../../services/core/agent-identity/index.js';
import { runtimeRegistry } from '../../../services/core/runtime-registry.js';
import type { SessionLocationStore } from '../../../services/core/runtime-seam/session-location-store.js';
import { resolveRuntimeTypeForNewSession } from '../../../services/session/launch/launch-session.js';
import { resolveChatPlace } from '../../../services/session/launch/resolve-chat-place.js';
import { acceptPersonPackageCommand } from '../../../services/session/package-commands/package-command-turn.js';
import type { RoomSessionPlacePort } from '../../../services/workspace/room-session-place.js';

/** What a person's chat scope reads: their chat sources, Mesh and the room binding port. */
export interface CommandChatDeps {
  /** The saved folders and person allocations; absent, no chat has a scope. */
  readonly personBirth?: SessionLocationStore;
  /** Mesh, for an agent-sourced chat's registration. */
  readonly meshCore?: Pick<MeshCore, 'getProjectPath'>;
  /** The room binding port, so a room seat's chat is never a person's. */
  readonly roomSessionPlace?: RoomSessionPlacePort;
}

/** Who is asking, as yes/no answers; built per door, never from the input. */
export interface CommandScopeCaller {
  /** Exactly `true` when the caller clears the agent bar (`clearsAgentBar`). */
  readonly clearsAgentBar: boolean;
  /** The first-Send bar on a chat folder (`firstSendBar`), asked only for such a caller. */
  firstSendBar(): FirstSendBarWord;
  /** The owner key their saved folders and chats are kept under, asked only after the bar passes. */
  ownerKey(): string;
}

/**
 * A hand route's caller, from its own request facts, by the same functions the
 * mount's facts come from.
 *
 * @param facts - The request's facts.
 */
export function commandScopeCallerOf(facts: RequestFacts): CommandScopeCaller {
  return {
    clearsAgentBar: clearsTheAgentBar(facts),
    firstSendBar: () => firstSendBar(firstSendBarAnswersOf(facts, PERSON_BAR.subject)),
    ownerKey: () => sessionLocationOwnerId(facts),
  };
}

/** What a scope decided: the runtime, the folder installed commands may come from, or a refusal. */
export type CommandScope =
  | { readonly runtime: AgentRuntime; readonly directory?: string; readonly refusal?: never }
  | { readonly refusal: PersonRefusal; readonly runtime?: never; readonly directory?: never };

/**
 * The runtime and folder a person's own chat lists commands for, as its first
 * Send would resolve them. No installed rows are offered without an
 * independently known personal folder.
 *
 * @param deps - The person's chat sources, Mesh and the room binding port.
 * @param caller - Who is asking; absent off HTTP, which gets no scope.
 * @param id - The chat.
 * @param cwd - The folder the request named, already inside the boundary.
 * @param runtimeHint - The runtime the request named, for a chat not yet bound.
 * @returns Nothing for anyone who does not clear the agent bar; else the
 *   runtime and, for the person's own chat, its folder, or the refusal a
 *   first Send would get on a chat with no runtime yet.
 */
export async function commandChatScope(
  deps: CommandChatDeps,
  caller: CommandScopeCaller | undefined,
  id: string,
  cwd?: string,
  runtimeHint?: string
): Promise<CommandScope | undefined> {
  if (!deps.personBirth || caller?.clearsAgentBar !== true) return;
  const source = observePersonChat(deps.personBirth, id);
  const ownership = await runtimeRegistry.resolveForSessionWithOwnership(id, {
    allowUnbound: true,
  });
  if (ownership.bound) {
    const runtime = ownership.runtime;
    // A chat with a runtime never refuses: installed commands are an extra only the person gets.
    if (!runtime.resolvePackageCommand || caller.firstSendBar() !== 'pass') return { runtime };
    const recorded =
      runtime.getSessionCwd?.(id) ??
      runtimeRegistry.getNativeSessionCwd(id) ??
      (await runtime.findSession?.(id))?.cwd;
    if (!recorded) return { runtime };
    const directory = await validateBoundaryOrDorkHome(recorded);
    if ((cwd && cwd !== directory) || isInsideRoomsDir(directory)) return { runtime };
    const place = await resolveChatPlace({
      sessionId: id,
      cwd: directory,
      roomSessionPlace: deps.roomSessionPlace,
    });
    return {
      runtime,
      directory:
        !('refusal' in place) && !place.forAgent && place.cwd === directory ? directory : undefined,
    };
  }
  if (!source) return;
  const bar = { refusal: () => firstSendBarRefusal(caller.firstSendBar(), PERSON_BAR) };
  const prepared = await preparePersonChat(
    deps.personBirth,
    id,
    { ...bar, ownerKey: () => caller.ownerKey() },
    source,
    deps.meshCore,
    cwd
  );
  if ('refusal' in prepared) return { refusal: prepared.refusal };
  const home = prepared.registeredAgentPath;
  const runtimeType = await resolveRuntimeTypeForNewSession({
    runtimeHint,
    agentPath: home,
    cwd: prepared.cwd ?? cwd,
  });
  const runtime = runtimeRegistry.get(runtimeType);
  const directory = home ?? prepared.cwd;
  if (
    !runtime.resolvePackageCommand ||
    !directory ||
    (home && cwd !== home) ||
    isInsideRoomsDir(directory)
  )
    return { runtime };
  const place = await resolveChatPlace({
    sessionId: id,
    cwd: directory,
    agentPath: home,
    roomSessionPlace: deps.roomSessionPlace,
  });
  return {
    runtime,
    directory:
      !('refusal' in place) && !place.forAgent && place.cwd === directory ? directory : undefined,
  };
}

/**
 * Whether the installed command a message names may be handed over (DOR-4440),
 * asked at the Send door so a refusal saves nothing and leaves the words in
 * the composer. Only a person may name one. A picked command is built from
 * {@link commandChatScope}, the commands list's own function: only a person's
 * own chat with a known folder may run it there, and a failed or missing
 * scope never lets one through. A typed one is words until the launch path's
 * own check decides.
 *
 * @param deps - The person's chat sources, Mesh and the room binding port.
 * @param caller - Who is asking.
 * @param id - The chat.
 * @param request - The message, its folder and runtime as the route prepared them.
 * @param person - Whether the message is the person's own turn.
 */
export async function packageCommandMayRun(
  deps: CommandChatDeps,
  caller: CommandScopeCaller | undefined,
  id: string,
  request: Pick<SendMessageRequest, 'content' | 'cwd' | 'runtime' | 'packageCommand'>,
  person: boolean
): Promise<boolean> {
  if (person !== true) return false;
  if (request.packageCommand?.kind !== 'selected') return true;
  const scope = await commandChatScope(deps, caller, id, request.cwd, request.runtime);
  if (!scope || scope.refusal || !scope.runtime.resolvePackageCommand || !scope.directory)
    return false;
  const runtime = scope.runtime;
  const choice = await acceptPersonPackageCommand(() => runtime, true, scope.directory, request);
  return choice !== 'unavailable';
}
