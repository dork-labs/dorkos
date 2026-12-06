/**
 * What a forwarding runtime hands its callers, built from a computer's answer
 * (spec `space-computer-contract` §6.2, step W8; Security's R1 to R5).
 *
 * The answer has already passed the read's allow list (`wire/read-answers.ts`).
 * Here the home fills, from its own knowledge, every field a caller could
 * decide on:
 *
 * - **A chat's mode is the home's** (`default` until step W15 binds the chat
 *   and keeps its settings), and its runtime is this forwarding runtime.
 * - **Who wrote a message is the home's to say** (R2): every message a person
 *   would read as theirs is labelled as coming from that computer's runtime
 *   (`promptSource: external`), whatever the computer claimed.
 * - **A folder stays a label** (R3): a chat's folder on the computer is never
 *   handed to a caller, so nothing on the home can open it, check it against
 *   protected paths or pass it to a file tool. The forwarding runtime keeps it
 *   only to name it back to the same computer.
 * - **No agent, room or run id from a computer reaches a decision** (R5): none
 *   is taken, so none is handed on. From step W11 an agent's id counts only for
 *   an agent synced to that computer (`agent-sync/synced-agents.ts`).
 * - **A snapshot's status, asks, queue, canvas and runs are the home's**:
 *   idle, none, none, none and unset, until the steps that build them on the
 *   home (W14, W15); the durable stream adds the canvas and the runs itself.
 *
 * @module services/core/hub-relay/forwarding-runtime/remote-answers
 */
import type { RuntimeCapabilities } from '@dorkos/shared/agent-runtime';
import type { HistoryMessage, Session } from '@dorkos/shared/types';
import type { SessionEvent, SessionSnapshot } from '@dorkos/shared/session-stream';
import {
  remoteEvent,
  type ReadAnswer,
  type RemoteHistoryMessage,
  type RemoteSession,
} from '@dorkos/shared/wire/read-answers';

/** The mode a chat on another computer reads as until step W15 keeps its own. */
export const REMOTE_PERMISSION_MODE = 'default';

/** Who a chat's messages are labelled as: the computer's runtime. */
export interface RemoteSource {
  /** The forwarding runtime's type, `remote:<hostId>:<runtimeType>`. */
  type: string;
  /** What a person reads for it: the computer's name and its runtime. */
  label: string;
}

/**
 * A listed chat as a caller sees it.
 *
 * @param session - The chat, as the allow list took it.
 * @param source - Whose it is.
 */
export function homeSession(session: RemoteSession, source: RemoteSource): Session {
  return {
    id: session.id,
    title: session.title,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    ...(session.lastMessagePreview !== undefined
      ? { lastMessagePreview: session.lastMessagePreview }
      : {}),
    ...(session.model !== undefined ? { model: session.model } : {}),
    ...(session.contextTokens !== undefined ? { contextTokens: session.contextTokens } : {}),
    permissionMode: REMOTE_PERMISSION_MODE,
    runtime: source.type,
  };
}

/**
 * A message as a caller sees it: a person's side of the chat is labelled as
 * the computer's runtime, never as the person, the system or a local agent.
 *
 * @param message - The message, as the allow list took it.
 * @param source - Whose it is.
 */
export function homeMessage(message: RemoteHistoryMessage, source: RemoteSource): HistoryMessage {
  if (message.role !== 'user') return { ...message };
  if (message.messageType === 'local_command_output' || message.messageType === 'compaction') {
    const { messageType: _messageType, ...rest } = message;
    return { ...rest, promptSource: { kind: 'external', label: source.label } };
  }
  return { ...message, promptSource: { kind: 'external', label: source.label } };
}

/**
 * A snapshot as a caller sees it.
 *
 * @param answer - The `session.snapshot` answer, as the allow list took it.
 * @param source - Whose it is.
 */
export function homeSnapshot(
  answer: ReadAnswer<'session.snapshot'>,
  source: RemoteSource
): SessionSnapshot {
  const { snapshot } = answer;
  const turn = snapshot.inProgressTurn
    ?.map(remoteEvent)
    .filter((event): event is SessionEvent => event !== null);
  return {
    messages: snapshot.messages.map((message) => homeMessage(message, source)),
    ...(snapshot.earlierMessages !== undefined
      ? { earlierMessages: snapshot.earlierMessages }
      : {}),
    inProgressTurn: turn ?? null,
    status: {
      contextUsage: null,
      cost: null,
      usage: null,
      accountUsage: null,
      cacheStats: null,
      model: snapshot.status?.model ?? null,
      permissionMode: REMOTE_PERMISSION_MODE,
      todoCounts: snapshot.status?.todoCounts ?? null,
      runningSubagentCount: 0,
      lifecycle: 'idle',
      lastError: null,
      limit: null,
    },
    pendingInteractions: [],
    queuedMessages: [],
    canvas: [],
    cursor: snapshot.cursor,
  };
}

/**
 * What a forwarding runtime declares: nothing it cannot do from here. Every
 * turn feature is off (the turn port carries turns), and the two recovery
 * features stay off until a measured run over the wire proves otherwise (step
 * 5 §7.2). Only what `runtime.describe` says about reading is taken from the
 * computer.
 *
 * @param type - The forwarding runtime's type.
 * @param described - What the computer's `runtime.describe` said, if it has.
 */
export function remoteCapabilities(
  type: string,
  described: ReadAnswer<'runtime.describe'> | null
): RuntimeCapabilities {
  return {
    type,
    supportsResume: described?.supportsResume ?? false,
    supportsMcp: false,
    supportsManagedMcpServers: false,
    supportsCostTracking: described?.supportsCostTracking ?? false,
    supportsToolApproval: false,
    supportsQuestionPrompt: false,
    supportsPlugins: false,
    supportsAccounts: false,
    supportsPersistentSession: false,
    supportsSteer: false,
    supportsContextStaging: false,
    wakesForLostBackgroundWork: false,
    continuesInterruptedTurn: false,
    nativeContext: [],
    mediaOutput: 'none',
    permissionModes: { supported: false, values: [] },
    settings: { configSection: null, supportsEffort: false, sections: [] },
    commandIntents: { compact: { supported: false } },
    features: {},
  };
}
