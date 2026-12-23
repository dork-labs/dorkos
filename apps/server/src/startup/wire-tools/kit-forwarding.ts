/**
 * A `tools.call` from an agent computer that names a computer-side kit tool
 * goes back to that computer as `kit.call` (spec `space-computer-contract`
 * §5.4, step W13). The home's gate decides it exactly as any other call; once
 * it allows the call, the kit capability's runner is this one, which sends
 * `kit.call` with the context the home built and waits for the answer across
 * drops (`hub-relay/kit-sender/kit-sender.ts`). The tool never runs on the
 * home.
 *
 * No home path crosses (Security S8): the home's in-process caller facts name
 * the agent's folder and the chat's folder on the home, and neither is sent.
 * The wire facts say only whether the home vouches for the agent as live; the
 * computer reads the agent's folder from its own placement. That is why
 * `get_session_count` and `accounts_probe` are not forwarded: they read a
 * folder the home resolved (a chat's folder, an account's folder), so they
 * stay home-run until the computer resolves the folder from its own placement.
 *
 * @module startup/wire-tools/kit-forwarding
 */
import { ulid } from 'ulidx';
import type { KitOutcome } from '@dorkos/shared/computer-kit';
import type { KitCallAnswer, KitCallRequest } from '@dorkos/shared/wire/kit';
import type { KitRunner } from '../../services/core/capability-kit/capability-kit.js';
import type { WireRequestResult } from '../../services/core/hub-relay/wire-requests.js';

/** Sends one `kit.call` to a computer, by its record's `dork:host:` reference. Never rejects. */
export type SendKitCall = (
  hostId: string,
  request: KitCallRequest,
  signal?: AbortSignal
) => Promise<WireRequestResult<KitCallAnswer>>;

/** The call the runner is for, as the computer named it. */
interface ForwardedCall {
  readonly hostId: string;
  readonly agentId: string;
  readonly sessionId: string;
  readonly runId?: string;
  /** The tool's MCP name, as the `tools.call` named it. */
  readonly tool: string;
}

/**
 * The kit runner for one wire call: its one kit call goes to the computer the
 * call came from.
 *
 * @param send - Sends a `kit.call`.
 * @param call - The call it is for.
 */
export function forwardingKitRunner(send: SendKitCall, call: ForwardedCall): KitRunner {
  return {
    runs: () => true,
    async call(_toolId, input, context, signal): Promise<KitOutcome> {
      const request: KitCallRequest = {
        op: 'kit.call',
        // Made once per call; the sender keeps it on every repeat after a drop.
        callId: ulid(),
        agentId: call.agentId,
        sessionId: call.sessionId,
        ...(call.runId !== undefined ? { runId: call.runId } : {}),
        tool: call.tool,
        input: input as KitCallRequest['input'],
        // Only whether the agent is live: never a folder of the home's (S8).
        callerFacts: { agentLive: context.callerFacts.agentPath !== undefined },
      };
      const result = await send(call.hostId, request, signal);
      if (result.ok) return result.body;
      return { ok: false, code: 'kit_unreachable', message: result.error.message };
    },
  };
}
