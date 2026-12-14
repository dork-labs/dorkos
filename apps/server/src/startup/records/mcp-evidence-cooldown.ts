/**
 * How often another computer's sign-in evidence may start this home's probe
 * (step W14-6, Security's S1): once a minute per agent and server. On a Mac a
 * turn reports evidence at most once; a computer's records could repeat it
 * without end, and every probe dials the server with the agent's own token.
 *
 * @module startup/records/mcp-evidence-cooldown
 */
import type { McpAuthEvidencePort } from '../../services/mesh/mcp-revocation.js';

/** How long one agent's server is left alone after a probe it asked for. */
const COOLDOWN_MS = 60_000;
/** Most agent-and-server pairs remembered; the oldest is forgotten first. */
const MAX_REMEMBERED = 2_000;

/**
 * The record port's probe, once a minute per agent home and server.
 *
 * @param probe - The revocation watch.
 * @param now - The clock.
 * @returns The same port, dropping a server probed for that agent in the last minute.
 */
export function coolDownMcpEvidence(
  probe: McpAuthEvidencePort,
  now: () => number = Date.now
): McpAuthEvidencePort {
  const last = new Map<string, number>();
  return (evidence) => {
    const at = now();
    const serverNames = evidence.serverNames.filter((name) => {
      const key = `${evidence.cwd}\n${name}`;
      const before = last.get(key);
      if (before !== undefined && at - before < COOLDOWN_MS) return false;
      last.delete(key);
      last.set(key, at);
      if (last.size > MAX_REMEMBERED) last.delete(last.keys().next().value!);
      return true;
    });
    if (serverNames.length > 0) probe({ ...evidence, serverNames });
  };
}
