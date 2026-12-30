/**
 * What `session_start` reads about the calling agent before it passes a level
 * on (DOR-3147, Security's scope 2026-10-20): what a person set for it, and
 * whether Full may pass on unnamed at all. Read from server-bound state only,
 * never from the tool's input; anything that cannot be read answers the
 * stricter way.
 *
 * @module services/conversations/chat-messages/spin-off/facts
 */
import type { StartServices } from './start-services.js';
import type { AgentRuntime, TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import { resolveUnattendedDefaultStop } from '../../../session/resolution/resolve-session-defaults.js';
import type { CallingChat, StartLevelFacts } from './session-start-permission.js';

/** The calling agent, as `session_start` resolved it. */
export interface StartCaller {
  /** The calling agent's folder. */
  agentPath: string;
  /** Its name, as Mesh lists it. */
  name: string;
  /** Its display name, as Mesh lists it. */
  displayName?: string;
  /** The calling chat, or null with none. */
  chat: Pick<CallingChat, 'sessionId' | 'chosenFull'> | null;
  /** The chat the agent's token names, for a call that names no chat of its own. */
  tokenChat?: string;
  /**
   * Whether the gate decided this call on a permission other than Allowed (a card stood, or
   * would have stood, before it), as the registry's own gate view says. Absent where no gate
   * decided it: read as asking.
   */
  raisedCard?: boolean;
}

/** The calling agent and the call. */
interface StartFactsInput {
  caller: StartCaller;
  /** The runtime the new chat runs on, for its configured default. */
  runtime: Pick<AgentRuntime, 'getCapabilities'>;
  /** The call's arguments, as the gate decided on them. */
  args: unknown;
}

/**
 * The ceiling a started session's first turn carries when its starter's turn
 * read an outsider's words, as the spread a launch takes; empty otherwise.
 *
 * It carries a teammate's chain and caps nothing (`ceilingCarrying`), so the
 * spin-off starts at the level asked for, or its own. A network hold rides as a
 * mark (DOR-3561): the spin-off keeps its level and is refused raises.
 *
 * @param services - The live services supplied by startup.
 * @param caller - Who is starting it: the calling chat, or only the agent.
 */
export function outsiderStartCeiling(
  services: StartServices,
  caller: Pick<StartCaller, 'agentPath' | 'chat' | 'tokenChat'>
): {
  permissionCeiling?: TurnPermissionCeiling;
  carriedMarks?: { outsider: true };
} {
  const bound = services.markedBoundOf(caller.chat?.sessionId, caller.agentPath, caller.tokenChat);
  // A named calling chat answers for itself, never through its agent's other chats (DOR-4698).
  // A spin-off's start carries no sources, so trusted reads still hold here (fewer-asks §8.2).
  const chat = caller.chat?.sessionId;
  const carried = chat
    ? services.sendingChatHolds(chat, services.lastTurnLevelOf(chat) !== undefined)
      ? { carriedMarks: { outsider: true as const } }
      : {}
    : services.carriedHoldOf(undefined, caller.agentPath);
  return bound === undefined ? carried : { permissionCeiling: bound, ...carried };
}

/**
 * Whether the started session's turn is noted as one that read outside words, because its
 * starter's chat had read some (DOR-4029): marks spread through agent hops, so memory, the browser
 * and the narrowing gate hold the spin-off back as they would its starter. A record, never a cap.
 *
 * @param services - The live services supplied by startup.
 * @param caller - Who is starting it: the calling chat, or only the agent.
 */
export function startCarriesWords(
  services: StartServices,
  caller: Pick<StartCaller, 'agentPath' | 'chat'>
): boolean {
  // The calling chat's own record only, never its agent's other chats (DOR-4698).
  return services.chatReadOutsideWords(caller.chat?.sessionId);
}

/**
 * Whether this call raised an approval card: the permission the gate decided it on was anything
 * but Allowed. Read from the gate's own view, handed in with the caller, never resolved again
 * here (Security S2). A card shows only the arguments a call sent, so a start behind one passes
 * no Full on unnamed. Unknown reads as raised.
 */
function raisesCard(input: StartFactsInput): boolean {
  return input.caller.raisedCard !== false;
}

/**
 * What a person set for the agent's Files & commands, else the configured
 * default; `'unknown'` while the person-set record cannot be trusted.
 */
function personSetStopOf(
  services: StartServices,
  input: StartFactsInput
): StartLevelFacts['personSetStop'] {
  const read = services.permissionGateSources().personSetFilesAndCommands;
  const set = read ? read(input.caller.agentPath) : 'unknown';
  if (set !== null) return set;
  return resolveUnattendedDefaultStop({
    configSection: input.runtime.getCapabilities().settings.configSection,
  });
}

/**
 * Read the facts an unmarked start is decided on.
 *
 * @param services - The live services supplied by startup.
 * @param caller - The calling agent, and its chat.
 * @param runtime - The runtime the new chat runs on.
 * @param args - The call's arguments, as the gate decided on them.
 */
export async function startLevelFacts(
  services: StartServices,
  caller: StartCaller,
  runtime: Pick<AgentRuntime, 'getCapabilities'>,
  args: unknown
): Promise<StartLevelFacts> {
  const input = { caller, runtime, args };
  const personSetStop = personSetStopOf(services, input);
  const held = services.isKept({
    projectPath: caller.agentPath,
    name: caller.name,
    ...(caller.displayName ? { displayName: caller.displayName } : {}),
  });
  return {
    personSetStop,
    fullUnnamedAllowed: !held && !raisesCard(input),
  };
}
