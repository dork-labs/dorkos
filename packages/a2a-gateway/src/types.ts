/**
 * The gateway's types: the card settings, and the port through which every
 * A2A request reaches DorkOS's direct send (spec `send-to-an-agent` §11).
 *
 * The gateway holds no task of its own and publishes nothing. A task is a
 * run: `message/send` is `agent.send`, `tasks/get` is `runs.get`,
 * `tasks/cancel` is `runs.halt`, and a stream is the run's own stream. The
 * host builds one {@link A2aSendPort} for each request, bound to the caller
 * its gate verified, so every rule the direct send has (who may send to
 * whom, who may read a run, the limits, the level and the marks) holds on
 * A2A too, and the gateway cannot widen any of them.
 *
 * @module a2a-gateway/types
 */
import type {
  AgentSendAnswer,
  AgentSendInput,
  RunHaltAnswer,
  RunRead,
  RunStreamEvent,
} from '@dorkos/shared/agent-send-schemas';
import type { AgentManifest } from '@dorkos/shared/mesh-schemas';

/** Configuration for Agent Card generation. */
export interface CardGeneratorConfig {
  /** Base URL where the DorkOS server is accessible (e.g., "https://dorkos.example.com"). */
  baseUrl: string;
  /** DorkOS version string for the Agent Card version field. */
  version: string;
}

/** A run as the gateway reads it: `runs.get`'s answer and the conversation key it was given. */
export type A2aRun = RunRead & {
  /** The run's conversation key, which the task answers as its `contextId`; `null` for none. */
  readonly conversationKey: string | null;
};

/**
 * Why the port refused, as the gateway answers it on the wire:
 *
 * - `not_found`: no such agent or run, or one this caller may not reach (the
 *   two answer alike, §5.3).
 * - `invalid_request`: the request cannot be sent as it is (a key in the
 *   wrong shape, a key reused for other words).
 * - `refused`: anything else the send refused (a limit, a paused agent, no
 *   caller); the sentence says why.
 */
export type A2aRefusalKind = 'not_found' | 'invalid_request' | 'refused';

/**
 * What a caller reads for an agent it may not send to and for one that does not
 * exist: one sentence, so an answer never says which it was (§5.3), and it says
 * who can change that.
 */
export const NO_SUCH_AGENT =
  'No agent with that id accepts messages from you. ' +
  'The owner of this DorkOS chooses who can send.';

/** A refusal from the port, with the sentence the caller reads. */
export class A2aRefusal extends Error {
  /**
   * Refuse, with the sentence the caller reads.
   *
   * @param kind - How the gateway answers it.
   * @param message - The sentence, safe to show the caller.
   */
  constructor(
    readonly kind: A2aRefusalKind,
    message: string
  ) {
    super(message);
    this.name = 'A2aRefusal';
  }
}

/**
 * DorkOS's direct send, for one A2A caller. Every method answers only what
 * that caller may see; anything else throws {@link A2aRefusal} `not_found`.
 * Only a refusal's sentence reaches the caller: the gateway logs any other
 * error and answers a fixed one (`guarded-port.ts`).
 */
export interface A2aSendPort {
  /** The agents this caller may send to: the same rule `agent.send` applies. */
  agents(): readonly AgentManifest[];
  /** `agent.send`, with this caller. */
  send(input: AgentSendInput): Promise<AgentSendAnswer>;
  /** `runs.get`, with the run's conversation key. */
  read(runId: string): Promise<A2aRun>;
  /** `runs.halt`. */
  halt(runId: string): Promise<RunHaltAnswer>;
  /**
   * The run's own stream, frame by frame, from now (a snapshot first) until
   * `run.ended`. Ends when `signal` aborts.
   */
  stream(runId: string, signal: AbortSignal): AsyncIterable<RunStreamEvent>;
}
