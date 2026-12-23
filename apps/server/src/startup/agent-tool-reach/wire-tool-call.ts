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
 * the home yet. A call from an ended run's background work is
 * refused over the wire for now: its frozen level and marks are applied to the
 * in-session facts locally, which a remote run does not have on the home.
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
import {
  ToolCallNotYours,
  type SourceCallDoor,
  type WireCaller,
} from '../../services/tools-port/index.js';
import type { FrozenTurnLevel } from '../../services/runs/turn-levels/run-turn-levels.js';

/**
 * Run one call from an agent computer through the registry.
 *
 * @param registry - The composed capability registry.
 * @param capability - The in-session capability the listed name stands for.
 * @param input - The arguments, as the computer sent them.
 * @param caller - The computer and agent the home proved.
 * @param signal - Ends the call when the computer gives it up.
 * @param frozen - Set for a call from an ended run's background work, which is refused here.
 * @param door - The handler's door to its inner tools (§5.11).
 */
export function invokeWireToolCall(
  registry: CapabilityRegistry,
  capability: CapabilityDefinition,
  input: unknown,
  caller: WireCaller,
  signal: AbortSignal | undefined,
  frozen: FrozenTurnLevel | undefined,
  door?: SourceCallDoor
): Promise<CallToolResult> {
  if (frozen) throw new ToolCallNotYours('an ended run’s background work over the wire');
  const viaComputer = { via: 'computer' as const, hostId: caller.proof.hostId };
  return runAsAgent(
    caller.identity,
    caller.sessionId,
    () =>
      invokeCapabilityAsMcpResult(
        registry,
        capability.id,
        input,
        {
          identity: caller.identity,
          agentIdentityPresented: true,
          sessionId: caller.sessionId,
          cwd: caller.identity.agentPath,
          mcpServer: 'in-session',
          wireComputer: caller.proof,
          ...(door ? { subCall: door.subCall } : {}),
          ...(door?.subCallOf ? { subCallOf: door.subCallOf } : {}),
        },
        // No live chat on the home: a held call's card is on the person's Needs you list.
        caller.hold ? { ...caller.hold, ...(signal ? { signal } : {}) } : undefined,
        signal
      ),
    { viaComputer }
  );
}
