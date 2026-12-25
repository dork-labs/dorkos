/**
 * Who a runtime's tool call with no live run was (Security's R1 ruling, C23b
 * part 2b): a helper calling after its turn ended. Dropping the row is worse
 * than keeping it, so it is written, not refused for having no run. The
 * computer's actor is only a claim; the space answers from its own run
 * record:
 *
 * - a chat more than one agent ran in (a room's chat) is DorkOS's, never a guess;
 * - else the agent of the chat's last ended run;
 * - else the chat's one agent;
 * - else DorkOS.
 *
 * The space's answer wins, and the row says when the claim differed. Never a
 * person: a record names no person kind.
 *
 * @module services/runs/records/runless
 */
import type { ComputerRecordOf } from '@dorkos/shared/computer-records';
import type { TurnRun } from '../run-types.js';
import type { RunlessToolUse } from './ports.js';

/** The run statuses a turn has ended in. */
const ENDED: ReadonlySet<TurnRun['status']> = new Set(['ended', 'settled']);

/**
 * The space's answer for a run-less tool call.
 *
 * @param record - The checked record; its entry is a runtime's tool call.
 * @param own - The chat's runs on the record's computer, oldest first; never empty.
 * @returns Who it was and on which runtime, and whether the computer claimed otherwise.
 */
export function runlessToolUse(
  record: ComputerRecordOf<'tool_use'>,
  own: readonly TurnRun[]
): RunlessToolUse {
  const agents = new Set(own.map((run) => run.agentId).filter((id) => id !== null));
  const lastEnded = own.filter((run) => ENDED.has(run.status)).at(-1);
  const agentId = agents.size > 1 ? null : (lastEnded?.agentId ?? [...agents][0] ?? null);
  const runtime = (lastEnded ?? own.at(-1))?.runtime ?? null;
  const { actor, entry } = record;
  const claimedAgent = actor.kind === 'agent' ? actor.agentId : null;
  const claimedRuntimes = [
    ...(actor.kind === 'runtime' ? [actor.runtime] : []),
    ...(entry.via === 'tool_call' ? [entry.runtime] : []),
  ];
  return {
    agentId,
    runtime,
    claimDiffered:
      claimedAgent !== agentId ||
      (runtime !== null && claimedRuntimes.some((claimed) => claimed !== runtime)),
  };
}
