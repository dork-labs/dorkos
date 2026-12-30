/**
 * The production halves of the agent-send seam (`ctx.agent.send`, DOR-2683):
 * how it reads a chat, its folder and whether it is busy, how it claims a
 * start slot for an agent's chat, and how it re-arms a chat's queue after a
 * restart. Split from `agent-send.ts` so the seam itself reads as delivery;
 * tests replace each of these.
 *
 * @module services/extensions/agent-send/agent-send-defaults
 */
import type { MeshCore } from '@dorkos/mesh';
import { logger } from '../../../lib/logger.js';
import { runtimeRegistry } from '../../core/runtime-registry.js';
import { agentPause } from '../../mesh/pause/agent-pause.js';
import {
  adoptQueuedMessages,
  markLeftoversPaused,
  rearmChatQueues,
  type WaitReasonOf,
} from '../../session/message-dispatcher.js';
import {
  verifyChatAgent,
  type ChatAgentRefusal,
  type VerifyChatAgentDeps,
} from '@dorkos/shared/verify-chat-agent';
import type { LaunchFacts, LaunchFactsQuestion } from '@dorkos/shared/turn-launch-facts';
import { chatBusy, launchFacts } from '../../core/computer-reads/computer-reads.js';
import { getSessionStartedByStore } from '../../conversations/chat-origin/session-started-by-store.js';
import { persistenceModeFor } from '../../session/projector-persistence.js';
import { getOrCreateProjector, peekProjector } from '../../session/session-state-projector.js';
import type { RoomSessionPlacePort } from '../../workspace/room-session-place.js';
import { getStartWorkService, type StartReservation } from '../start-work.js';

const CHAT_QUEUE_RESUME_WARNING_MAX = 1_000;
const chatQueueResumeWarnings = new Set<string>();

/**
 * Forget boot-recovery warning history. Tests use this to model a new process.
 *
 * @internal Exported for testing.
 */
export function resetChatQueueResumeWarnings(): void {
  chatQueueResumeWarnings.clear();
}

/** Log one recovery refusal for this chat and reason during the current process. */
function warnResumeRefusal(
  sessionId: string,
  reason: string,
  message: string,
  details: Record<string, unknown>
): void {
  const key = `${sessionId}:${reason}`;
  if (chatQueueResumeWarnings.has(key)) return;
  if (chatQueueResumeWarnings.size >= CHAT_QUEUE_RESUME_WARNING_MAX) {
    chatQueueResumeWarnings.clear();
  }
  chatQueueResumeWarnings.add(key);
  logger.warn(message, { sessionId, ...details });
}

/** A successful recovery makes any prior refusal fresh if this chat blocks again. */
function clearResumeRefusals(sessionId: string): void {
  const prefix = `${sessionId}:`;
  for (const key of chatQueueResumeWarnings) {
    if (key.startsWith(prefix)) chatQueueResumeWarnings.delete(key);
  }
}

/** Production verification collaborators with selected test seams replaced. */
function chatAgentDeps(overrides: Partial<VerifyChatAgentDeps>): VerifyChatAgentDeps {
  return {
    registeredAgentPaths: () => undefined,
    pausedAgentOfTurn: (opts) => agentPause()?.pausedAgentOfTurn(opts),
    ...overrides,
  };
}

/** The computer's `launchFacts` read, as boot recovery asks it. */
export type LaunchAsk = (question: LaunchFactsQuestion) => Promise<LaunchFacts | undefined>;

/** Keep a refused recovery row on disk and warn once for its reason. */
function refuseChatAgent(sessionId: string, refusal: ChatAgentRefusal): void {
  if (refusal.reason === 'agent-not-registered') {
    warnResumeRefusal(
      sessionId,
      refusal.reason,
      '[MessageDispatcher] queued messages kept because their agent is not registered',
      { reason: refusal.reason }
    );
    return;
  }
  warnResumeRefusal(
    sessionId,
    refusal.reason,
    '[MessageDispatcher] queued messages kept because their agent is paused',
    { reason: refusal.reason, agentId: refusal.agent.id }
  );
}

/** What DorkOS knows about a chat an extension names. */
export interface SessionFacts {
  /** Whether a session row binds it to a runtime: DorkOS has seen it start. */
  bound: boolean;
  /** `session_metadata.launch_origin`, or null. */
  launchOrigin: string | null;
  /** `session_metadata.agent_path`, or null. */
  agentPath: string | null;
  /** The extension at the root of the chat's chain of starters (`session_started_by`), or null. */
  startedByExtension: string | null;
  /** Whether a room answers for this chat (its room binding). */
  roomBound: boolean;
  /**
   * Whether the room binding port was there to ask, so a false `roomBound` means no room answers
   * for the chat rather than that rooms are not wired yet. Unset reads as not known.
   */
  roomsWired?: boolean;
}

/**
 * What DorkOS knows about a chat, read from the session registry, the
 * started-by record and the room binding port.
 *
 * @param roomSessionPlace - The room port, read at call time.
 */
export function describeSessionFor(
  roomSessionPlace: (() => RoomSessionPlacePort | undefined) | undefined
): (sessionId: string) => Promise<SessionFacts> {
  return async (sessionId) => {
    const rooms = roomSessionPlace?.();
    return {
      bound: (await runtimeRegistry.resolveSessionRuntime(sessionId)).bound,
      launchOrigin: runtimeRegistry.getSessionLaunchOrigin(sessionId),
      agentPath: await runtimeRegistry.getSessionAgentPath(sessionId),
      startedByExtension: getSessionStartedByStore()?.get(sessionId)?.originExtensionId ?? null,
      roomBound: (rooms?.roomFor(sessionId) ?? null) !== null,
      roomsWired: rooms !== undefined,
    };
  };
}

/**
 * The folder currently known in memory: the live projector's, else the
 * runtime's live binding. Unknown after a restart for a chat nobody has opened
 * since; a caller starting work must still resolve the chat's durable place.
 *
 * @param sessionId - The chat.
 */
export async function liveSessionCwd(sessionId: string): Promise<string | undefined> {
  const live = peekProjector(sessionId)?.cwd;
  if (live) return live;
  try {
    const runtime = await runtimeRegistry.resolveForSession(sessionId);
    return runtime.getSessionCwd?.(runtime.getInternalSessionId(sessionId) ?? sessionId);
  } catch {
    return undefined;
  }
}

/**
 * Whether anything at all is running in a chat right now, asked of the computer
 * (`chatBusy`): a live run, a turn with no run, or a runtime still holding the
 * chat. Rejects when the computer cannot say, as it always did, so each caller
 * keeps its own answer for a read that fails.
 *
 * @param sessionId - The chat.
 */
export async function isSessionBusy(sessionId: string): Promise<boolean> {
  const busy = await chatBusy(sessionId);
  if (busy === undefined) throw new Error('this computer has not said whether the chat is busy');
  return busy;
}

/**
 * Claim a start slot for an agent's new kept chat through the start-work
 * seam, so it says who started it and counts against the extension's limits.
 *
 * @param extensionId - The extension opening it.
 * @param sessionId - The new chat's id.
 */
export function reserveKeptChat(
  extensionId: string,
  sessionId: string
): { ok: true; reservation: StartReservation } | { ok: false; message: string } | null {
  const startWork = getStartWorkService();
  if (!startWork) return null;
  const claimed = startWork.reserve({
    sessionId,
    kind: 'extension',
    extensionId,
    startedBySessionId: null,
    originExtensionId: extensionId,
    reason: 'it sends this agent messages',
  });
  return claimed.ok ? claimed : { ok: false, message: claimed.error.message };
}

/**
 * Re-arm a chat's queued rows after a restart, rather than waiting for the
 * next message to that chat to adopt them.
 *
 * @param sessionId - The chat.
 * @param liveCwd - The folder currently known in memory, when any.
 * @param ask - The computer's `launchFacts` read (a test passes its own); the room's
 *   place is the computer's own to read.
 * @param agentOverrides - Live Mesh and pause readers, with optional test seams.
 * @param rows - `orFromApps`: re-arm a mini app's rows too, not only other chats'.
 *   `everyRow`: a person's too, but for words a pause held (`waitReasonOf`).
 * @internal Exported for testing.
 */
export async function resumeChatQueue(
  sessionId: string,
  liveCwd: string | undefined,
  ask: LaunchAsk = launchFacts,
  agentOverrides: Partial<VerifyChatAgentDeps> = {},
  rows: { orFromApps?: boolean; everyRow?: boolean; waitReasonOf?: WaitReasonOf } = {}
): Promise<void> {
  const agentPath = (await runtimeRegistry.getSessionAgentPath(sessionId)) ?? undefined;
  const verification = chatAgentDeps(agentOverrides);
  if (agentPath !== undefined) {
    const refusal = verifyChatAgent({ agentPath }, verification);
    if (refusal) {
      refuseChatAgent(sessionId, refusal);
      return;
    }
  }
  const facts = await ask({
    chat: sessionId,
    place: {
      kind: 'resolve',
      ...(liveCwd !== undefined ? { folder: liveCwd } : {}),
      ...(agentPath !== undefined ? { agent: agentPath } : {}),
    },
  });
  const place = facts?.chat?.place;
  // The computer gave no answer: the rows stay on disk for the next pass.
  if (place === undefined) return;
  if ('refusal' in place) {
    warnResumeRefusal(
      sessionId,
      `place:${place.refusal.code}`,
      '[MessageDispatcher] queued messages kept after place refusal',
      { refusalCode: place.refusal.code }
    );
    return;
  }
  const { cwd, forAgent, additionalDirectories } = place;
  if (agentPath !== undefined) {
    const refusal = verifyChatAgent(
      {
        agentPath,
        turn: { cwd, ...(forAgent !== undefined ? { forAgent } : {}) },
      },
      verification
    );
    if (refusal) {
      if (rows.everyRow && refusal.reason !== 'agent-not-registered') {
        markLeftoversPaused(sessionId);
      }
      refuseChatAgent(sessionId, refusal);
      return;
    }
  }
  const { runtime } = await runtimeRegistry.resolveForSessionWithOwnership(sessionId, {
    allowUnbound: true,
  });
  const projector = getOrCreateProjector(sessionId, cwd, {
    persist: persistenceModeFor(runtime.getCapabilities()),
  });
  if (cwd !== undefined) projector.cwd = cwd;
  adoptQueuedMessages({
    sessionId,
    projector,
    runtime,
    ...(cwd !== undefined ? { cwd } : {}),
    ...(forAgent !== undefined ? { forAgent } : {}),
    ...(additionalDirectories !== undefined ? { additionalDirectories } : {}),
    onlyFromChats: rows.everyRow !== true,
    ...(rows.orFromApps ? { orFromApps: true } : {}),
    ...(rows.waitReasonOf ? { waitReasonOf: rows.waitReasonOf } : {}),
  });
  clearResumeRefusals(sessionId);
}

/**
 * Run every chat whose queued messages nothing is running: other chats' rows
 * and mini apps' rows alike (DOR-3287, DOR-5232). The server runs it at boot,
 * on the health tick, and the moment a pause is lifted, so a row a pause held
 * runs with nobody else sending.
 *
 * @param deps.meshCore - The live Mesh accessor, for which folders are agents' homes.
 * @param deps.cwdOf - A chat's live folder (the projector's, else its record).
 * @param deps.ask - The computer's `launchFacts` read, for a test.
 * @param deps.waitReasonOf - What a row's turn waits for: a chat that was waiting for a
 *   free agent program resumes with a person's words too.
 * @returns How many chats were resumed.
 */
export function resumeStrandedChatQueues(deps: {
  meshCore: () => Pick<MeshCore, 'listWithPaths'> | undefined;
  cwdOf?: (sessionId: string) => Promise<string | undefined>;
  ask?: LaunchAsk;
  waitReasonOf?: WaitReasonOf;
}): Promise<number> {
  const cwdOf = deps.cwdOf ?? liveSessionCwd;
  return rearmChatQueues({
    waitReasonOf: deps.waitReasonOf,
    resume: async (id, everyRow) =>
      resumeChatQueue(
        id,
        await cwdOf(id),
        deps.ask ?? launchFacts,
        {
          registeredAgentPaths: () =>
            deps
              .meshCore()
              ?.listWithPaths()
              .map((agent) => agent.projectPath),
        },
        { orFromApps: true, everyRow, waitReasonOf: deps.waitReasonOf }
      ),
  });
}

/**
 * Build the default queue recovery callback from the service's late-bound ports.
 *
 * @param meshCore - The live Mesh accessor already held by the service.
 * @param rows - `orFromApps`: re-arm a mini app's rows too, not only other chats'.
 */
export function resumeChatQueueFor(
  meshCore: () => Pick<MeshCore, 'listWithPaths'> | undefined,
  rows: { orFromApps?: boolean } = {}
): (sessionId: string, cwd: string | undefined) => Promise<void> {
  return (sessionId, cwd) =>
    resumeChatQueue(
      sessionId,
      cwd,
      launchFacts,
      {
        registeredAgentPaths: () =>
          meshCore()
            ?.listWithPaths()
            .map((agent) => agent.projectPath),
      },
      rows
    );
}
