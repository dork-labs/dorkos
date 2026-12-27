/**
 * The list of DorkOS tools one turn is shown, computed on the space side for its rules object (C23b
 * part 3, Security's ruling C): what a Blocked permission hides from its agent (spec
 * `agent-permissions` D15), and what the caller's level refuses (spec `member-checks` §7.4).
 *
 * @module startup/runtimes/turn-tool-list
 */
import {
  createInSessionContextResolver,
  homeOf,
  type HomeResolution,
} from '@dorkos/shared/agent-facts';
import type { TurnRulesTools } from '@dorkos/shared/turn-rules';
import { logger } from '../../lib/logger.js';
import { getAgentIdentityService } from '../../services/core/agent-identity/index.js';
import {
  renderBlockedAreaLines,
  resolveToolVisibilityFor,
} from '../../services/core/capabilities/catalog/tool-visibility.js';

/**
 * Compute the list for one turn, or for the turn an agent would run next.
 *
 * @param anchor - Whose identity the turn's calls carry: its agent's home, nobody, or a refusal.
 * @param sessionId - The chat, when there is one.
 * @returns The list, or `undefined` when it could not be computed: the turn is then shown no tool.
 */
export async function turnToolList(
  anchor: HomeResolution,
  sessionId?: string
): Promise<Omit<TurnRulesTools, 'held'> | undefined> {
  try {
    // The facts the turn's calls carry, so its list and its calls name the same caller.
    const caller = await createInSessionContextResolver(anchor, async (home) =>
      getAgentIdentityService()?.describeAgent(home)
    )();
    const visibility = await resolveToolVisibilityFor(homeOf(anchor), {}, {
      ...caller,
      ...(sessionId !== undefined ? { sessionId } : {}),
    } as Parameters<typeof resolveToolVisibilityFor>[2]);
    return {
      built: true,
      hidden: [...visibility.hiddenToolNames],
      blockedAreas: [...visibility.blockedAreas],
      blockedNote: renderBlockedAreaLines(visibility.blockedAreas),
    };
  } catch (err) {
    logger.warn('[turn-rules] could not list a turn\u2019s tools; it is shown none', {
      err: err instanceof Error ? err.message : String(err),
    });
    return undefined;
  }
}
