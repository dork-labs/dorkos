/**
 * Access rules read through the agent id fold (DOR-5604). A rule written for
 * an agent by an id that is not a ULID (`relay.agent.<ns>.<old>`) still applies
 * to that agent under its folded id, whether or not the boot move rewrote the
 * rule: a person's deny never stops matching because a write failed.
 *
 * @module relay/agent-subject-fold
 */
import { AGENT_ID_PATTERN } from '@dorkos/shared/dork-ref';
import { agentIdFoldGeneration, agentIdsLimitedBy, namesAgent } from '@dorkos/shared/agent-id-fold';
import { matchesPattern } from './subject-matcher.js';

const AGENT_PREFIX = 'relay.agent.';

/** Each rule pattern's folded forms, by pattern and use, for the generation in {@link cachedAt}. */
const cache = new Map<string, string[]>();
let cachedAt = -1;

/**
 * The pattern with its last token folded, once for each agent it names by an
 * old name; none otherwise. A wildcard, a ULID, or an old name that is still an
 * agent's own id is left alone. The boot step's recorded folds count with no
 * install id (DOR-5632); for an allow rule, only a trusted one does (P3). An
 * old name two records disagree about names every agent they give it, for a
 * deny rule only (P2).
 */
function foldedPatterns(pattern: string, grants: boolean): string[] {
  if (!pattern.startsWith(AGENT_PREFIX)) return [];
  // One hash per rule pattern, not per message: kept while the fold's answers stand.
  const now = agentIdFoldGeneration();
  if (cachedAt !== now) {
    cache.clear();
    cachedAt = now;
  }
  const key = `${grants ? 'allow' : 'deny'} ${pattern}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const last = pattern.slice(pattern.lastIndexOf('.') + 1);
  let result: string[] = [];
  if (last !== '*' && last !== '>' && !AGENT_ID_PATTERN.test(last)) {
    result = agentIdsLimitedBy(last)
      .filter((id) => namesAgent(last, id, { grants }))
      .map((id) => pattern.slice(0, pattern.length - last.length) + id);
  }
  cache.set(key, result);
  return result;
}

/**
 * Whether a subject matches a rule's pattern, as written or through the fold.
 *
 * @param subject - The concrete subject.
 * @param pattern - The rule's pattern.
 * @param grants - The rule allows, so only a fold that may carry grants applies.
 */
export function matchesThroughFold(subject: string, pattern: string, grants = false): boolean {
  if (matchesPattern(subject, pattern)) return true;
  return foldedPatterns(pattern, grants).some((through) => matchesPattern(subject, through));
}
