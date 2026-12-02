/**
 * Access rules read through the agent id fold (DOR-5604). A rule written for
 * an agent by an id that is not a ULID (`relay.agent.<ns>.<old>`) still applies
 * to that agent under its folded id, whether or not the boot move rewrote the
 * rule: a person's deny never stops matching because a write failed.
 *
 * @module relay/agent-subject-fold
 */
import { AGENT_ID_PATTERN } from '@dorkos/shared/dork-ref';
import { agentIdFoldConfigured, foldAgentId, namesAgent } from '@dorkos/shared/agent-id-fold';
import { matchesPattern } from './subject-matcher.js';

const AGENT_PREFIX = 'relay.agent.';

/**
 * The pattern with its last token folded, when it names an agent by an old
 * name; `null` otherwise. A wildcard, a ULID, or an old name that is still an
 * agent's own id is left alone.
 */
function foldedPattern(pattern: string): string | null {
  if (!pattern.startsWith(AGENT_PREFIX) || !agentIdFoldConfigured()) return null;
  const last = pattern.slice(pattern.lastIndexOf('.') + 1);
  if (last === '*' || last === '>' || AGENT_ID_PATTERN.test(last)) return null;
  const id = foldAgentId(last);
  return id && namesAgent(last, id) ? pattern.slice(0, pattern.length - last.length) + id : null;
}

/**
 * Whether a subject matches a rule's pattern, as written or through the fold.
 *
 * @param subject - The concrete subject.
 * @param pattern - The rule's pattern.
 */
export function matchesThroughFold(subject: string, pattern: string): boolean {
  if (matchesPattern(subject, pattern)) return true;
  const through = foldedPattern(pattern);
  return through !== null && matchesPattern(subject, through);
}
