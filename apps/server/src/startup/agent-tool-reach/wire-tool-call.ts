/**
 * One DorkOS tool call from an agent computer, as the registry runs it (spec
 * `space-computer-contract` §5.3, step W12, DOR-5291).
 *
 * The tools port has already bound the call to its run on that computer. Here it
 * goes into the registry's one gate as that run's agent, with the home's proof
 * of the computer in its context, so the gate applies the wire table and every
 * row the call writes names the computer (`source: { via: 'computer', hostId }`).
 *
 * A call that needs a person's yes waits for it, when the caller brings a hold:
 * the card is on the person's Needs you list, since the chat has no stream on
 * the home yet. A call from an ended run's background work is decided at the
 * level and marks the home froze as that run's turn ended, by the same rule as
 * one on this computer (`factsAtFrozenLevel`), never at more: the home has no
 * live turn to read there, so the call never counts as made from a chat set to
 * Full, and an outsider mark makes it a marked turn's.
 *
 * Kept beside `registry-tool-source.ts`, which calls it in one line.
 *
 * @module startup/agent-tool-reach/wire-tool-call
 */
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type {
  CapabilityDefinition,
  CapabilityRegistry,
} from '../../services/core/capabilities/index.js';
import { invokeCapabilityAsMcpResult } from '../../services/core/capabilities/mcp-projection.js';
import { runAsAgent } from '../../services/record/audit/audit-trail.js';
import type { WireCaller } from '../../services/tools-port/index.js';
import { runAsMarkedCall } from '../../services/core/turn-power/running-turn-marks.js';
import { marksHold } from '../../services/core/turn-power/turn-marks.js';
import type { FrozenTurnLevel } from '../../services/runs/turn-levels/run-turn-levels.js';
import { primaryOf } from '../../services/session/resolution/session-key-registry.js';
import { factsAtFrozenLevel } from './in-session-call.js';

/** A helper's turn facts before its run's frozen level holds them: the loosest mode, held, not Full. */
const HELPER_FACTS = Object.freeze({
  chosenFull: false,
  ceilinged: true,
  runtime: 'claude-code',
  runningMode: 'bypassPermissions',
  neverAsks: false,
});

/**
 * Run one call from an agent computer through the registry.
 *
 * @param registry - The composed capability registry.
 * @param capability - The in-session capability the listed name stands for.
 * @param input - The arguments, as the computer sent them.
 * @param caller - The computer and agent the home proved.
 * @param signal - Ends the call when the computer gives it up.
 * @param frozen - For a call from an ended run's background work, the level and marks that run
 *   ended at, and the chat's marks now.
 */
export async function invokeWireToolCall(
  registry: CapabilityRegistry,
  capability: CapabilityDefinition,
  input: unknown,
  caller: WireCaller,
  signal: AbortSignal | undefined,
  frozen: FrozenTurnLevel | undefined
): Promise<CallToolResult> {
  const { sessionId } = caller;
  const { agentPath } = caller.identity;
  const helper = frozen
    ? await factsAtFrozenLevel(async () => ({ sessionTurnFacts: HELPER_FACTS }), frozen)(
        capability.id,
        signal
      )
    : undefined;
  const viaComputer = { via: 'computer' as const, hostId: caller.proof.hostId };
  const invoke = () =>
    runAsAgent(
      caller.identity,
      sessionId,
      () =>
        invokeCapabilityAsMcpResult(
          registry,
          capability.id,
          input,
          {
            ...helper,
            identity: caller.identity,
            agentIdentityPresented: true,
            sessionId,
            cwd: agentPath,
            mcpServer: 'in-session',
            wireComputer: caller.proof,
          },
          // No live chat on the home: a held call's card is on the person's Needs you list.
          caller.hold ? { ...caller.hold, ...(signal ? { signal } : {}) } : undefined,
          signal
        ),
      { viaComputer }
    );
  // As on this computer, a teammate's mark holds nothing for a person (DOR-3440).
  const marked = frozen !== undefined && marksHold(frozen.marks);
  return marked ? runAsMarkedCall({ sessionId, agentPath, primaryOf }, invoke) : invoke();
}
