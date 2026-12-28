/**
 * The A2A gateway's port onto the direct send (spec `send-to-an-agent` §11.1,
 * D12): for one request, `agent.send`, `runs.get` and `runs.halt` through the
 * capability registry, and the run's own stream, each with the caller the
 * one builder named from what the gate verified (`callerOfRequest`), never
 * from the request's body or headers (P39).
 *
 * So every rule the other doors have holds on A2A: the send policy decides
 * who may send to whom, and the cards list only the agents it admits
 * (`sendAdmits`, the function `agent.send` calls); a run is read, stopped or
 * streamed only by a caller that may read it (`readableRun`), so a peer or a
 * key with its own conversations' reach sees only its own runs (§8.7, §9.5);
 * a key below Act stops only the runs it started (§9.6); the limits, the level
 * and the marks are the send's.
 *
 * @module routes/a2a-send-port
 */
import { z } from 'zod';
import { A2aRefusal, type A2aRun, type A2aSendPort } from '@dorkos/a2a-gateway';
import type { MeshCore } from '@dorkos/mesh';
import {
  AgentSendAnswerSchema,
  RunHaltAnswerSchema,
  RunReadSchema,
  RunStreamEventSchema,
  type RunStreamEvent,
} from '@dorkos/shared/agent-send-schemas';
import type { RequestFacts } from '../http/request-facts.js';
import { presentsAgentIdentity } from '../lib/http/agent-identity-header.js';
import { keyWritesOf } from '../lib/program-reach/key-writes.js';
import { outsideSeatScopeOf } from '../lib/program-reach/program-reach.js';
import {
  CapabilityGateRefusal,
  CapabilityToolError,
  type CapabilityRegistry,
} from '../services/core/capabilities/index.js';
import {
  callerContext,
  type PeerCredential,
} from '../services/core/capabilities/context/caller.js';
import { sessionAccountFacts } from '../services/core/member-checks/member-directory.js';
import { runStreamDeps } from '../services/runs/sends/run-doors.js';
import { runStreamHub } from '../services/runs/sends/run-stream.js';
import { sendAdmits } from '../services/runs/sends/send-capability.js';
import { capabilityRequestFacts } from './capability-dispatch.js';
import { callerOfRequest } from './capability-caller.js';
import { toolRefusalProblem } from './capability-refusals.js';
import { admitRunReader } from './run-stream-admission.js';

/** What the port reads of the running server. */
export interface A2aSendPortDeps {
  /** The composed registry, or `undefined` while the server is still starting. */
  readonly registry: () => CapabilityRegistry | undefined;
  /** The agent registry, for the cards. */
  readonly meshCore: Pick<MeshCore, 'list'>;
}

/**
 * A refusal as the gateway answers it, its sentence from the fixed table. Any
 * other error, a gate's refusal included, is passed on as it is: the gateway
 * logs it and tells the caller nothing of it (`guarded-port.ts`).
 */
function refusalOf(err: unknown): unknown {
  if (err instanceof z.ZodError) {
    return new A2aRefusal('invalid_request', 'The request does not fit what a send takes.');
  }
  if (!(err instanceof CapabilityToolError)) return err;
  const problem = toolRefusalProblem(err.payload);
  const detail = problem.detail ?? problem.title;
  if (problem.status === 404) return new A2aRefusal('not_found', detail);
  if (problem.status === 400 || problem.status === 413 || problem.status === 422) {
    return new A2aRefusal('invalid_request', detail);
  }
  return new A2aRefusal('refused', detail);
}

/** One SSE frame of the run stream, as its event. */
function frameEvent(frame: string): RunStreamEvent | undefined {
  const data = frame.split('\n').find((line) => line.startsWith('data: '));
  if (!data) return undefined;
  const parsed = RunStreamEventSchema.safeParse(JSON.parse(data.slice('data: '.length)));
  return parsed.success ? parsed.data : undefined;
}

/**
 * The port for one A2A request.
 *
 * @param deps - The registry and the agents.
 * @param facts - The request's facts, after the chain and the credential check.
 * @param peer - The peer credential the credential check accepted, if one did.
 */
export function a2aSendPortFor(
  deps: A2aSendPortDeps,
  facts: RequestFacts,
  peer: PeerCredential | undefined
): A2aSendPort {
  const callerPass = callerOfRequest(peer !== undefined ? { ...facts, peer } : facts);
  const { caller } = callerContext({ callerPass });
  // A live agent has its own read rules; otherwise a key with `own` reach and a peer are seat-bound.
  const seatScope = outsideSeatScopeOf({
    ...(facts.agentIdentity ? { identity: facts.agentIdentity } : {}),
    ...(facts.user ? { user: facts.user } : {}),
    ...(peer !== undefined ? { peer } : {}),
  });
  // What a key may change, by its level, as on `/mcp`.
  const keyWrites = keyWritesOf({
    ...(facts.agentIdentity ? { identity: facts.agentIdentity } : {}),
    ...(facts.user ? { user: facts.user } : {}),
  });

  const invoke = async <T>(id: string, input: unknown, schema: z.ZodType<T>): Promise<T> => {
    const registry = deps.registry();
    if (!registry) throw new A2aRefusal('refused', 'DorkOS is still starting.');
    let answer: unknown;
    try {
      answer = await registry.invoke(id, input, {
        ...(callerPass ? { callerPass } : {}),
        ...(facts.agentIdentity ? { identity: facts.agentIdentity } : {}),
        ...(presentsAgentIdentity(facts) ? { agentIdentityPresented: true } : {}),
        ...sessionAccountFacts(facts.user),
        ...(seatScope ? { seatScope } : {}),
        ...(keyWrites ? { keyWrites } : {}),
        request: capabilityRequestFacts(facts),
      });
    } catch (err) {
      throw refusalOf(err);
    }
    return schema.parse(answer);
  };

  const read = async (runId: string): Promise<A2aRun> => {
    const run = await invoke('runs.get', { runId }, RunReadSchema);
    const send = runStreamDeps()?.store.ofRun(run.runId);
    return { ...run, conversationKey: send?.conversationKey ?? null };
  };

  async function* stream(runId: string, signal: AbortSignal): AsyncIterable<RunStreamEvent> {
    const registry = deps.registry();
    const hub = runStreamHub();
    if (!registry || !hub) throw new A2aRefusal('refused', 'DorkOS is still starting.');
    // Said before anything opens: the hub decides what a reader hears by who it is.
    if (!caller) throw refusalOf(new CapabilityToolError({ code: 'SEND_CALLER_UNIDENTIFIED' }));
    // The whole verified identity: the gate asks it, and the hub fences an agent's reply, and
    // marks the chat its token names, by it.
    const reader = {
      caller,
      ...(facts.agentIdentity ? { identity: facts.agentIdentity } : {}),
    };
    let admitted;
    try {
      admitted = await admitRunReader({ registry, hub }, reader, runId);
    } catch (err) {
      throw refusalOf(err);
    }
    if ('refused' in admitted) {
      const { refused } = admitted;
      // A member's refusal is the capability's own; any other is the gate's.
      throw refused.outcome === 'member_refused'
        ? refusalOf(new CapabilityToolError(refused.payload))
        : new CapabilityGateRefusal(refused);
    }
    const release = hub.reserve(caller);
    if (!release) {
      throw new A2aRefusal('refused', 'Too many live connections are open. Try again soon.');
    }
    const queue: RunStreamEvent[] = [];
    let closed = false;
    let wake: (() => void) | undefined;
    const nudge = () => {
      wake?.();
      wake = undefined;
    };
    let leave: (() => void) | undefined;
    try {
      leave = await hub.open(admitted.run, {
        write: (frame) => {
          const event = frameEvent(frame);
          if (event) queue.push(event);
          nudge();
        },
        close: () => {
          closed = true;
          nudge();
        },
        context: reader,
      });
      signal.addEventListener('abort', nudge, { once: true });
      for (;;) {
        while (queue.length > 0) yield queue.shift()!;
        if (closed || signal.aborted) return;
        await new Promise<void>((resolve) => (wake = resolve));
      }
    } finally {
      signal.removeEventListener('abort', nudge);
      leave?.();
      release();
    }
  }

  return {
    agents: () => {
      const sendDeps = runStreamDeps();
      if (!caller || !sendDeps) return [];
      return deps.meshCore.list().filter((agent) => sendAdmits(sendDeps, caller, agent.id));
    },
    send: (input) => invoke('agent.send', input, AgentSendAnswerSchema),
    read,
    halt: (runId) => invoke('runs.halt', { runId }, RunHaltAnswerSchema),
    stream,
  };
}
