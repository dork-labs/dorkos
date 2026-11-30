/** Resolve a personal command palette in the same runtime and directory as first Send. */
import type { SessionRouteDeps } from './sessions.js';
import type { RequestFacts } from '../http/request-facts.js';
import { isPersonTurn } from '../lib/caller-authority.js';
import { validateBoundaryOrDorkHome } from '../lib/boundary.js';
import { isInsideRoomsDir } from '../services/core/agent-identity/index.js';
import { runtimeRegistry } from '../services/core/runtime-registry.js';
import { resolveRuntimeTypeForNewSession } from '../services/session/launch/launch-session.js';
import { resolveChatPlace } from '../services/session/launch/resolve-chat-place.js';
import type { SessionLocationStore } from '../services/core/runtime-seam/session-location-store.js';
import { observePersonChat, preparePersonChat } from './session-person-birth.js';

/** What a person's chat scope reads: their chat sources, Mesh and the room binding port. */
export type CommandChatDeps = Pick<SessionRouteDeps, 'meshCore' | 'roomSessionPlace'> & {
  personBirth?: SessionLocationStore;
};

/**
 * The runtime and folder a person's own chat lists commands for, as its first
 * Send would resolve them. No installed rows are offered without an
 * independently known personal directory.
 *
 * @param deps - The person's chat sources, Mesh and the room binding port.
 * @param facts - Who is asking.
 * @param id - The chat.
 * @param cwd - The folder the request named, already inside the boundary.
 * @param runtimeHint - The runtime the request named, for a chat not yet bound.
 * @returns Nothing for anyone but the person; else the runtime, the folder
 *   installed commands may come from, or the refusal a first Send would get.
 */
export async function commandChatScope(
  deps: CommandChatDeps,
  facts: RequestFacts,
  id: string,
  cwd?: string,
  runtimeHint?: string
) {
  if (!deps.personBirth || !isPersonTurn(facts)) return;
  const source = observePersonChat(deps.personBirth, id);
  const ownership = await runtimeRegistry.resolveForSessionWithOwnership(id, {
    allowUnbound: true,
  });
  if (ownership.bound) {
    const runtime = ownership.runtime;
    if (!runtime.resolvePackageCommand) return { runtime };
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
  const prepared = await preparePersonChat(deps.personBirth, id, facts, source, deps.meshCore, cwd);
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
