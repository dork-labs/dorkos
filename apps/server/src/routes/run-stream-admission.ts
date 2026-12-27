/**
 * Who may open one run's stream (spec `send-to-an-agent` §9.2, §9.5), asked the
 * same way by every door that opens one: first the gate `runs.get` runs, so an
 * area the owner blocked for an agent or a program is blocked here too, then the
 * reader check. Both before anything is sent.
 *
 * @module routes/run-stream-admission
 */
import type { AgentIdentity } from '../services/core/agent-identity/index.js';
import type { CallerIdentity } from '../services/core/capabilities/context/caller.js';
import type { CapabilityRegistry } from '../services/core/capabilities/index.js';
import {
  authorizeCapability,
  type AuthorizeDecision,
} from '../services/core/capabilities/tier-enforcement.js';
import { readableRun } from '../services/runs/sends/run-reader.js';
import type { RunStreamHub } from '../services/runs/sends/run-stream.js';
import type { TurnRun } from '../services/runs/run-types.js';

/** The run to stream, or what the gate answered instead. */
type RunStreamAdmission =
  | { readonly run: TurnRun }
  | { readonly refused: Exclude<AuthorizeDecision, { outcome: 'allowed' }> };

/**
 * Admit a reader to a run's stream.
 *
 * @param doors - The capability registry the gate reads, and the stream hub.
 * @param reader - Who is calling, and the agent identity its token resolved to.
 * @param runRef - The run's id, or its `dork:turn:` reference.
 * @throws {CapabilityToolError} As `readableRun` refuses.
 */
export async function admitRunReader(
  doors: { readonly registry: CapabilityRegistry; readonly hub: RunStreamHub },
  reader: { readonly caller: CallerIdentity; readonly identity?: AgentIdentity },
  runRef: string
): Promise<RunStreamAdmission> {
  // The person reads their own runs whatever they blocked for agents, as on `runs.get`.
  if (reader.caller.kind !== 'person') {
    const decision = await authorizeCapability(
      doors.registry,
      'runs.get',
      { runId: runRef },
      reader.identity ? { identity: reader.identity } : {}
    );
    if (decision.outcome !== 'allowed') return { refused: decision };
  }
  return { run: readableRun(doors.hub.deps, reader.caller, runRef) };
}
