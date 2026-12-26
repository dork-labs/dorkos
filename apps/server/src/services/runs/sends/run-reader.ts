/**
 * Who may read a run (spec `send-to-an-agent` §9.5), the one check behind
 * `runs.get`, `runs.halt` and the run stream: the caller that started it (its
 * caller key is the run's `agent_sends.caller_key`), the person, and a program
 * whose owner gave its key all-chats reach (§8.7). A run any other origin
 * started has no send row, so only the person and an all-reach program read
 * it, as its chat is read.
 *
 * Everyone else, and a run that does not exist, gets the same `not_found`
 * with the same sentence, so a refusal says nothing about whether a run is
 * there. A call with no server-set caller is refused `caller_unidentified`.
 * Each read is counted against the caller's read limit (§10.4) before the run
 * is looked up, so probing for ids costs the same as reading.
 *
 * @module services/runs/sends/run-reader
 */
import { parseDorkReference } from '@dorkos/shared/dork-ref';
import type { CallerIdentity } from '../../core/capabilities/context/caller.js';
import { CapabilityToolError } from '../../core/capabilities/capability-definition.js';
import { mcpSeatScopeOf, programTurnOf } from '../../../lib/program-reach/program-reach.js';
import type { TurnRun } from '../run-types.js';
import { callerKeyOf, type DirectSendDeps } from './send-deps.js';
import { sendRefusal } from './send-refusals.js';

/**
 * The run's bare id: the input as it came, or the id inside a `dork:turn:`
 * reference.
 *
 * @param runRef - A run id or its `dork:turn:` reference.
 */
function runIdOf(runRef: string): string {
  const parsed = parseDorkReference(runRef, 'turn');
  return parsed.ok ? parsed.value.id : runRef;
}

/**
 * Whether this caller may read a run whose send row says `startedBy` started
 * it: the starter, the person, or a program whose key reaches all chats.
 */
function mayRead(caller: CallerIdentity, startedBy: string | undefined): boolean {
  if (startedBy !== undefined && startedBy === callerKeyOf(caller)) return true;
  if (caller.kind === 'person') return true;
  return caller.kind === 'program' && mcpSeatScopeOf({ keyId: caller.keyId }) === undefined;
}

/**
 * Whether this caller may stop a run it may read (§9.6): any but a program
 * below Act, which stops only the runs it started.
 *
 * @param deps - The send store.
 * @param caller - Who is calling, as the server set it.
 * @param runId - The run's id.
 */
export function mayStop(
  deps: Pick<DirectSendDeps, 'store'>,
  caller: CallerIdentity,
  runId: string
): boolean {
  if (caller.kind !== 'program') return true;
  const { asks, reach } = programTurnOf(caller.keyId).bound;
  if (reach !== 'read' && asks !== 'always') return true;
  return deps.store.ofRun(runId)?.caller.key === callerKeyOf(caller);
}

/**
 * The run this caller may read, or the refusal it gets (§9.5).
 *
 * @param deps - The send store, the limits and the space face.
 * @param caller - Who is calling, as the server set it; `undefined` when no door named one.
 * @param runRef - The run's id, or its `dork:turn:` reference.
 * @throws {CapabilityToolError} `SEND_CALLER_UNIDENTIFIED` with no caller,
 *   `SEND_RATE_LIMITED` past the read limit, `RUN_NOT_FOUND` for a run this
 *   caller may not read or that does not exist, `NOT_READY` before boot built
 *   the space face.
 */
export function readableRun(
  deps: Pick<DirectSendDeps, 'store' | 'limits' | 'port'>,
  caller: CallerIdentity | undefined,
  runRef: string
): TurnRun {
  if (!caller) throw sendRefusal('SEND_CALLER_UNIDENTIFIED');
  deps.limits.takeRead(callerKeyOf(caller));
  const port = deps.port();
  if (!port) {
    throw new CapabilityToolError({ code: 'NOT_READY', error: 'DorkOS is still starting.' });
  }
  const run = visibleRun(deps, caller, runRef);
  if (!run) throw sendRefusal('RUN_NOT_FOUND');
  return run;
}

/**
 * The run this caller may read, or `undefined` for one it may not or that does
 * not exist: {@link readableRun}'s lookup with no limit taken and no refusal,
 * for naming a run on an approval card before the call runs (`runs.halt`).
 *
 * @param deps - The send store and the space face.
 * @param caller - Who is calling, as the server set it.
 * @param runRef - The run's id, or its `dork:turn:` reference.
 */
export function visibleRun(
  deps: Pick<DirectSendDeps, 'store' | 'port'>,
  caller: CallerIdentity,
  runRef: string
): TurnRun | undefined {
  const runId = runIdOf(runRef);
  const run = deps.port()?.get(runId);
  return run && mayRead(caller, deps.store.ofRun(runId)?.caller.key) ? run : undefined;
}
