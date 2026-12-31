/**
 * What the direct-send doors read (`agent.send`, `runs.get`, `runs.halt`,
 * spec `send-to-an-agent` §4, §9): the send store, the limits, the space face
 * and the space's record of agents. Boot builds one and hands it to the
 * capability registry's deps.
 *
 * @module services/runs/sends/send-deps
 */
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import type { SessionStaysOn } from '@dorkos/shared/schemas';
import type { HistoryMessage } from '@dorkos/shared/types';
import type { CapabilityHandlerContext } from '../../core/capabilities/index.js';
import type { DirectSender } from '../../mesh/send-policy/send-policy-store.js';
import type { RunStore } from '../run-store.js';
import type { TurnRun } from '../run-types.js';
import type { SpaceTurnPort } from '../turn-port.js';
import type { AgentSendStore } from './send-store.js';
import type { SendLimits } from './send-limits.js';
import type { SendClaims } from './send-claims.js';

/** The chat a call comes from, mid-turn, and its agent's home. */
interface CallingChat {
  readonly chatId: string;
  readonly agentPath: string;
}

/** What a calling agent's work carries onto what it starts. */
export interface AgentTurnHold {
  readonly ceiling?: TurnPermissionCeiling;
  readonly marked: boolean;
}

/** What a call's surface verified about its chat, as `callerChatOf` reads it. */
type CallerChatFacts = Pick<CapabilityHandlerContext, 'identity' | 'sessionId' | 'serverPrincipal'>;

/** What the doors read. */
export interface DirectSendDeps {
  /** The seats and the sends. */
  readonly store: AgentSendStore;
  /** Each caller's counts. */
  readonly limits: SendLimits;
  /** The claims on idempotency keys being accepted now. */
  readonly claims: SendClaims;
  /** The space face, once boot has built it. */
  readonly port: () => SpaceTurnPort | undefined;
  /**
   * The run record's own reads a send needs (only the run store reads the
   * runs table, §4.2): the run a start key made, and the open runs of sends.
   */
  readonly runs: () => Pick<RunStore, 'findByStartKey' | 'frozen' | 'annotate'> | undefined;
  // agent.send: what other domains know, handed in at boot (each a narrow function,
  // so `services/runs` imports no other domain for them).
  /** Whether the space's record of agents has this id. */
  readonly agentExists: (agentId: string) => boolean;
  /** Whether an agent's send policy admits this sender (§10.1). */
  readonly admits: (agentId: string, sender: DirectSender) => boolean;
  /** The agent's name when it is paused, else `undefined`. */
  readonly pausedAgent: (agentId: string) => string | undefined;
  /** Whether files in a folder run on their own, so a key there needs Full autonomy (`touchesRunLaterPlace`). */
  readonly runsFilesLater: (folder: string) => boolean;
  /** A program's name, as its owner gave it. */
  readonly programName: (keyId: string) => string;
  /** An agent's name. */
  readonly agentName: (agentId: string) => string;
  /**
   * The chat a call comes from, by its verified agent token (`callerChatOf`), or
   * `undefined` when the token names no chat that is mid-turn: a script that
   * outlived its turn, a restart, a runtime whose tokens name no chat.
   */
  readonly callingChat: (context: CallerChatFacts) => Promise<CallingChat | undefined>;
  /**
   * Copy a calling agent's chat's saved record of outside words to the chat its words go to, before
   * the run starts; an unknown source when the calling chat is not known. It marks nothing.
   */
  readonly carryRecord: (from: string | undefined, to: string) => void;
  /**
   * What a calling agent's work carries (§7.6): its bounds, and whether it holds
   * outside words. Asked of the calling chat alone, as a `chat_send` is; with no
   * chat, of the agent's running turns, but a key's limit of the chat its token
   * names when it names one.
   */
  readonly agentTurnHold: (
    agentPath: string,
    chat: CallingChat | undefined,
    tokenChat?: string
  ) => AgentTurnHold;
  /**
   * The computer side's facts for a kept chat (§6.3): whether it is bound, and
   * to which agent home. A chat that is gone answers unbound.
   */
  readonly describeChat: (sessionId: string) => Promise<{ bound: boolean; agentPath?: string }>;
  /** The computer a chat stays on after its agent moved away (W18): a kept one is not used again. */
  readonly staysOn?: (sessionId: string) => SessionStaysOn | undefined;
  /**
   * The words the agent has written so far in a run's own turn, for a run stream
   * first opened mid-reply (§9.2); empty when the turn open in its chat is not
   * this run's (`runtimeTurnRef`), or none is.
   */
  readonly replySoFar: (run: Pick<TurnRun, 'sessionId' | 'runtimeTurnRef'>) => string;
  // runs.get / runs.halt: the reply's read, fence and mark, handed in at boot the same way.
  /** A chat's history as the app reads it (`chatHistoryOf`): the runtime's own, senders stamped. */
  readonly chatHistory: (sessionId: string) => Promise<readonly HistoryMessage[]>;
  /** The id a queue row's message is sent to the runtime under (`runtimeMessageIdFor`). */
  readonly sentIdOf: (queueMessageId: string) => string;
  /**
   * A run's reply as an agent reads it: inside the fence for another agent's
   * words (`renderChatMessage`), from the run's agent and chat (§9.1).
   */
  readonly fenceReply: (from: { agentId: string | null; chatId: string }, text: string) => string;
  /** Whether a chat ever held words from outside (`chatHoldsOutsideText`). */
  readonly holdsOutsideWords: (chatId: string) => boolean;
  /**
   * Mark the calling chat's turn with where another chat's words came from, as
   * `chat.read` does (`chatReadSources`, `markCallerTurnWithSources`): nothing for
   * a chat that only ever held the team's words (§9.1, read class `self`).
   */
  readonly markChatRead: (reader: CallingChat, chatId: string) => void;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** Sending to an agent directly and reading its runs (DOR-5319). */
    directSendDeps?: DirectSendDeps;
  }
}

// The one caller key, shared with the approval gate (`approvalBindsCaller`).
export { callerKeyOf } from '../../core/capabilities/capability-definition.js';
