/**
 * Access rules read through the agent id fold (DOR-5604). A rule written for
 * an agent by an id that is not a ULID (`relay.agent.<ns>.<old>`) still applies
 * to that agent under its folded id, whether or not the boot move rewrote the
 * rule: a person's deny never stops matching because a write failed.
 *
 * @module relay/agent-subject-fold
 */
import { AGENT_ID_PATTERN } from '@dorkos/shared/dork-ref';
import {
  agentIdFoldConfigured,
  agentIdFoldGeneration,
  foldAgentId,
  namesAgent,
} from '@dorkos/shared/agent-id-fold';
import { matchesPattern } from './subject-matcher.js';

const AGENT_PREFIX = 'relay.agent.';

/** Each rule pattern's folded form, for the fold generation in {@link cachedAt}. */
const cache = new Map<string, string | null>();
let cachedAt = -1;

/**
 * The pattern with its last token folded, when it names an agent by an old
 * name; `null` otherwise. A wildcard, a ULID, or an old name that is still an
 * agent's own id is left alone.
 */
function foldedPattern(pattern: string): string | null {
  if (!pattern.startsWith(AGENT_PREFIX) || !agentIdFoldConfigured()) return null;
  // One hash per rule pattern, not per message: kept while the fold's answers stand.
  const now = agentIdFoldGeneration();
  if (cachedAt !== now) {
    cache.clear();
    cachedAt = now;
  }
  const cached = cache.get(pattern);
  if (cached !== undefined) return cached;
  const last = pattern.slice(pattern.lastIndexOf('.') + 1);
  let result: string | null = null;
  if (last !== '*' && last !== '>' && !AGENT_ID_PATTERN.test(last)) {
    const id = foldAgentId(last);
    if (id && namesAgent(last, id)) result = pattern.slice(0, pattern.length - last.length) + id;
  }
  cache.set(pattern, result);
  return result;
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
