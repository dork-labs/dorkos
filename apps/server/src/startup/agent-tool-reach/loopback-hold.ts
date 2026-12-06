/**
 * Holds for DorkOS tools on the loopback listener (spec
 * `computer-side-starts-alone` §5.1, step C10-5b; proof D3).
 *
 * On Codex, OpenCode and Doe, a DorkOS tool that needs a person's yes waited
 * for nothing: it answered at once with the poll payload. This builds the same
 * in-session surface Claude Code's tools get, from the turn's live facts, so a
 * fresh ask waits for the person and resumes on their answer.
 *
 * Everything comes from the server's own turn facts (security H5): the
 * binding's current owner (`resolveToolTurn`), its event queue and its signal,
 * never the call's arguments. Anything uncertain answers as today, with the
 * poll payload, never a run (H4): no live owner, a refused read, an unattended
 * turn. The hold ends when the call's signal or the turn's ends (H1): the
 * 630 s tool timeout, the turn ending, a stop, a revoked binding or a new
 * owner. The registry still gates and the approvals service still decides
 * (H3); this only lets the ask wait.
 *
 * This works where the turn's queue and the approval service share one
 * process. A turn on another computer keeps the poll answer until W12
 * (DOR-5291) says how the home holds and where the card shows.
 *
 * @module startup/agent-tool-reach/loopback-hold
 */
import type { InSessionSurface } from '../../services/core/capabilities/mcp-projection.js';
import type {
  RuntimeToolCaller,
  ServerPrincipalProof,
} from '../../services/core/connections-lease/index.js';
import type { LoopbackCaller } from '../../services/tools-port/index.js';

/** The surface a loopback call may hold on, or none. */
export type LoopbackHoldOf = (
  caller: LoopbackCaller,
  signal: AbortSignal
) => Promise<InSessionSurface | undefined>;

/**
 * Build the loopback hold.
 *
 * @param principals - Resolves a verified runtime proof to its turn's live owner.
 * @param approvals - The approval service a hold waits on.
 * @param isCurrent - Whether a principal's binding is still current, read after a yes (C10-5d).
 */
export function loopbackHold(
  principals: { resolveToolTurn(principal: ServerPrincipalProof): Promise<RuntimeToolCaller> },
  approvals: NonNullable<InSessionSurface['approvals']>,
  isCurrent: (principal: ServerPrincipalProof) => boolean
): LoopbackHoldOf {
  return async (caller, signal) => {
    let toolTurn: RuntimeToolCaller;
    let facts: ReturnType<RuntimeToolCaller['read']>;
    try {
      toolTurn = await principals.resolveToolTurn(caller.principal);
      facts = toolTurn.read();
    } catch {
      return undefined;
    }
    if (facts.unattended) return undefined;
    return {
      approvals,
      session: facts.session,
      signal: AbortSignal.any([signal, facts.signal]),
      // Read fresh on each ask; a refused read means nobody can answer (no hold).
      unattended: () => {
        try {
          return toolTurn.read().unattended;
        } catch {
          return true;
        }
      },
      // A revoke reaches a live turn only at its next renewal, so a yes rechecks the binding.
      stillBound: () => {
        try {
          return isCurrent(caller.principal);
        } catch {
          return false;
        }
      },
    };
  };
}
