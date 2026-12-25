/**
 * What the direct-send doors read (`agent.send`, `runs.get`, `runs.halt`,
 * spec `send-to-an-agent` §4, §9): the send store, the limits, the space face
 * and the space's record of agents. Boot builds one and hands it to the
 * capability registry's deps.
 *
 * @module services/runs/sends/send-deps
 */
import type { TurnPermissionCeiling } from '@dorkos/shared/agent-runtime';
import type { HistoryMessage } from '@dorkos/shared/types';
import type { CallerIdentity } from '../../core/capabilities/context/caller.js';
import type { CapabilityHandlerContext } from '../../core/capabilities/index.js';
import type { DirectSender } from '../../mesh/send-policy/send-policy-store.js';
import type { RunStore } from '../run-store.js';
import type { SpaceTurnPort } from '../turn-port.js';
import type { AgentSendStore } from './send-store.js';
import type { SendLimits } from './send-limits.js';
import type { SendClaims } from './send-claims.js';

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
  readonly runs: () => Pick<RunStore, 'findByStartKey' | 'frozen'> | undefined;
  // agent.send: what other domains know, handed in at boot (each a narrow function,
  // so `services/runs` imports no other domain for them).
  /** Whether the space's record of agents has this id. */
  readonly agentExists: (agentId: string) => boolean;
  /** Whether an agent's send policy admits this sender (§10.1). */
  readonly admits: (agentId: string, sender: DirectSender) => boolean;
  /** The agent's name when it is paused, else `undefined`. */
  readonly pausedAgent: (agentId: string) => string | undefined;
  /** A program's name, as its owner gave it. */
  readonly programName: (keyId: string) => string;
  /** An agent's name. */
  readonly agentName: (agentId: string) => string;
  /** What an agent's own running turns carry: their bounds and whether one was marked (§7.6). */
  readonly agentTurnHold: (agentPath: string) => {
    readonly ceiling?: TurnPermissionCeiling;
    readonly marked: boolean;
  };
  /**
   * The computer side's facts for a kept chat (§6.3): whether it is bound, and
   * to which agent home. A chat that is gone answers unbound.
   */
  readonly describeChat: (sessionId: string) => Promise<{ bound: boolean; agentPath?: string }>;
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
  /**
   * Mark the calling turn with where a chat's words came from, as `chat.read`
   * does (`chatReadSources`, `markCallerTurnWithSources`): nothing for a chat
   * that only ever held the team's words (§9.1, read class `self`).
   */
  readonly markChatRead: (context: CapabilityHandlerContext, chatId: string) => void;
}

declare module '../../core/capabilities/capability-definition.js' {
  interface CapabilityDeps {
    /** Sending to an agent directly and reading its runs (DOR-5319). */
    directSendDeps?: DirectSendDeps;
  }
}

/**
 * The caller key a caller's seats, sends and limits are kept under (§6.2):
 * `<kind>:<id>`, from the credential only, never from the door.
 *
 * @param caller - Who is calling, as the server set it.
 */
export function callerKeyOf(caller: CallerIdentity): string {
  switch (caller.kind) {
    case 'person':
      return `person:${caller.accountId ?? 'this-computer'}`;
    case 'program':
      return `program:${caller.keyId}`;
    case 'agent':
      return `agent:${caller.agentId}`;
    case 'peer':
      return `peer:${caller.credential}`;
  }
}
