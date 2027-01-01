/**
 * DorkOS's asks, kept on every OpenCode session so a project's own config
 * cannot switch them off (DOR-4394).
 *
 * DorkOS injects its ask config at the top level (`OPENCODE_CONFIG_CONTENT`),
 * but OpenCode decides an ask from the agent's resolved rules, then the
 * session's, and the last match wins. A cloned project's `opencode.json`
 * could therefore turn bash, edits or fetches back to `allow` for the agent
 * that runs the turn: under `agent.<name>`, under the older `mode.<name>`, or
 * by naming its own agent as `default_agent`. Live on the pinned 1.19.3, each
 * of those ran bash with no ask, so DorkOS's shell check never saw it.
 *
 * Two things close it:
 *
 * - **The session carries DorkOS's asks.** Session rules come after every
 *   agent's, so they win whichever agent runs the turn.
 * - **An unsafe task target is refused.** `task` starts whichever agent it
 *   names, a primary one included, and that child session keeps only its
 *   parent's denies, not its asks. So when any agent's own rules would skip
 *   the ask, `task` is refused for every target, which also passes down.
 *
 * A turn whose sender may not start helpers refuses `task` too, for that turn
 * only. OpenCode only ever appends to a session's rules, so the next turn that
 * may use helpers appends its agent's own `task` rules again.
 *
 * @module services/runtimes/opencode/messaging/session-rules
 */
import { OPENCODE_SIDECAR_CONFIG } from '../server-manager.js';

/** One OpenCode permission rule, as a session or an agent stores it. */
export interface OpenCodeRule {
  permission: string;
  pattern: string;
  action: 'allow' | 'ask' | 'deny';
}

/** An agent as `GET /agent` resolves it: its kind and its whole ruleset. */
export interface OpenCodeAgentRules {
  name: string;
  mode: 'primary' | 'subagent' | 'all';
  hidden?: boolean | null;
  permission: readonly OpenCodeRule[];
}

/** DorkOS's injected asks, as rules, in the order the sidecar resolves them. */
const DORKOS_SESSION_RULES: readonly OpenCodeRule[] = Object.entries(
  OPENCODE_SIDECAR_CONFIG.permission
).flatMap(([permission, value]) =>
  typeof value === 'string'
    ? [{ permission, pattern: '*', action: value }]
    : Object.entries(value).map(([pattern, action]) => ({ permission, pattern, action }))
);

/**
 * Every rule DorkOS keeps on a session: its injected asks, then a reach
 * outside the session's folder, which DorkOS's folder grants answer
 * (`directory-grants.ts`). OpenCode asks for that by default, so a project
 * could turn it to `allow`. The sidecar's own tool output and plans stay open,
 * as OpenCode leaves them, so reading its own output never asks.
 *
 * @param dataDir - The sidecar's data folder (`resolveOpenCodeDataDir`).
 * @internal Exported for testing.
 */
export function dorkosSessionRules(dataDir: string): OpenCodeRule[] {
  return [
    ...DORKOS_SESSION_RULES,
    { permission: 'external_directory', pattern: '*', action: 'ask' },
    { permission: 'external_directory', pattern: `${dataDir}/tool-output/*`, action: 'allow' },
    { permission: 'external_directory', pattern: `${dataDir}/plans/*`, action: 'allow' },
  ];
}

/** OpenCode's own scratch folder, which its built-in `explore` subagent may reach. */
const OPENCODE_SCRATCH: OpenCodeRule = {
  permission: 'external_directory',
  pattern: '/tmp/opencode/*',
  action: 'allow',
};

/** OpenCode's permission wildcard: `*` stands for anything, and `?` for one character. */
function wildcard(rulePermission: string, flags = ''): RegExp {
  const pattern = rulePermission
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${pattern}$`, flags);
}

function matchesKey(rulePermission: string, key: string): boolean {
  return wildcard(rulePermission).test(key);
}

// Search is a single ask for the root. Use the sidecar's last matching read
// rule for each entry, including the example-file exception. The flags
// follow OpenCode 1.19.3's Wildcard.match for these star-only patterns.
const readRules = DORKOS_SESSION_RULES.filter((rule) => rule.permission === 'read')
  .reverse()
  .map(({ pattern, action }) => ({
    match: wildcard(pattern, process.platform === 'win32' ? 'is' : 's'),
    action,
  }));

/** Whether an entry in a search is refused by OpenCode's managed read rules. */
export function nativeReadDenied(target: string): boolean {
  return readRules.find(({ match }) => match.test(target))?.action === 'deny';
}

/** The index of the last rule `test` accepts, or -1. */
function lastIndexWhere(
  rules: readonly OpenCodeRule[],
  test: (r: OpenCodeRule) => boolean
): number {
  for (let i = rules.length - 1; i >= 0; i--) if (test(rules[i]!)) return i;
  return -1;
}

function sameRule(a: OpenCodeRule, b: OpenCodeRule): boolean {
  return a.permission === b.permission && a.pattern === b.pattern && a.action === b.action;
}

/**
 * Whether a ruleset still ends in DorkOS's asks for every key it guards: for
 * each, DorkOS's own `*` rule is there, and nothing after it that applies to
 * the key allows more than DorkOS's own rules do. Stricter rules are fine.
 *
 * @param rules - A session's or an agent's resolved rules, oldest first.
 * @param dataDir - The sidecar's data folder.
 * @param tolerated - Allows OpenCode itself adds that count as DorkOS's own.
 * @internal Exported for testing.
 */
export function holdsDorkosAsks(
  rules: readonly OpenCodeRule[],
  dataDir: string,
  tolerated: readonly OpenCodeRule[] = []
): boolean {
  const mine = [...dorkosSessionRules(dataDir), ...tolerated];
  return [...new Set(mine.map((r) => r.permission))].every((key) => {
    const own = mine.filter((r) => r.permission === key);
    const anchor = lastIndexWhere(rules, (r) => sameRule(r, own[0]!));
    if (anchor < 0) return false;
    return rules
      .slice(anchor + 1)
      .filter((r) => matchesKey(r.permission, key))
      .every((r) => r.action !== 'allow' || own.some((mine) => sameRule(mine, r)));
  });
}

/** Every target refused. */
const NO_HELPERS: OpenCodeRule = { permission: 'task', pattern: '*', action: 'deny' };

/**
 * Goes just before the `task` rules DorkOS sets for a turn, to tell them from the lasting refusal.
 * It names no agent, and the rule for every target that always follows it decides instead.
 */
const SET_BY_TURN: OpenCodeRule = {
  permission: 'task',
  pattern: 'dorkos:set-by-turn',
  action: 'deny',
};

/** The rules that decide `task`: the last one for every target, and what comes after it. */
function taskRules(rules: readonly OpenCodeRule[]): OpenCodeRule[] {
  const own = rules
    .filter((rule) => matchesKey(rule.permission, 'task'))
    .map((rule) => ({ ...rule, permission: 'task' }));
  const last = lastIndexWhere(own, (rule) => rule.pattern === '*');
  // OpenCode asks when no rule matches.
  return last < 0 ? [{ ...NO_HELPERS, action: 'ask' }, ...own] : own.slice(last);
}

/** Whether a session's rules refuse `task` for every target. */
function refusesTask(rules: readonly OpenCodeRule[]): boolean {
  const deciding = taskRules(rules);
  return deciding.length === 1 && sameRule(deciding[0]!, NO_HELPERS);
}

/** Whether a session holds the refusal made because an agent would skip DorkOS's asks. */
function refusedForAgent(rules: readonly OpenCodeRule[]): boolean {
  return rules.some(
    (rule, i) => sameRule(rule, NO_HELPERS) && !(i > 0 && sameRule(rules[i - 1]!, SET_BY_TURN))
  );
}

/** The agent a turn runs when it names none. OpenCode lists its default agent first. */
function defaultAgent(agents: readonly OpenCodeAgentRules[]): OpenCodeAgentRules | undefined {
  return agents.find((agent) => agent.mode !== 'subagent' && agent.hidden !== true);
}

/**
 * The line the model reads on every turn its session refuses `task`
 * (DOR-4447), so a refused helper is not a mystery. The sidecar loads no
 * project config (`NO_PROJECT_CODE`), so the agent at fault is one set up on
 * this computer (the person's own or OpenCode's built-in), and the deny stays
 * on the session once added, so the reason is in the past tense: it stays true
 * after the person fixes that agent. The line blames no project and never names
 * the agent: an agent's display name is free text anyone can set.
 */
export const HELPERS_REFUSED_NOTE =
  'Helpers (the task tool) are off in this chat. They were turned off because an OpenCode ' +
  "agent set up on this computer would have skipped DorkOS's approval asks. Do the work yourself.";

/** The line the model reads in a turn whose sender may not start helpers. */
export const HELPERS_OFF_THIS_TURN_NOTE =
  'Helpers (the task tool) are off for this turn because of who sent the message. They can be ' +
  'on again in a later turn. Do the work yourself.';

/** Why `task` is refused: an agent that would skip DorkOS's asks, or this turn's sender. */
type HelpersOff = 'agent' | 'turn';

/**
 * The rules a session needs added before a turn: DorkOS's asks when it does
 * not hold them yet (a new or older session), and its `task` rules. Those are
 * a lasting deny for every target when any agent's own rules would skip the
 * asks, a deny for this turn when its sender may not start helpers, and the
 * agent's own again on the next turn that may. Also reports when the
 * resolved agents still require the helper restriction.
 * OpenCode only ever appends to a session's rules, so this never repeats one.
 *
 * @param session - The session's stored rules, if any.
 * @param agents - The project's agents, as the sidecar resolves them.
 * @param dataDir - The sidecar's data folder.
 * @param turn - Whether this turn's sender may start helpers.
 */
export function planSessionRules(
  session: readonly OpenCodeRule[] | undefined,
  agents: readonly OpenCodeAgentRules[],
  dataDir: string,
  turn: { helpersAllowed: boolean }
): { added: OpenCodeRule[]; requiresHelperRestriction: boolean; helpersOff?: HelpersOff } {
  const current = session ?? [];
  const added = holdsDorkosAsks(current, dataDir) ? [] : dorkosSessionRules(dataDir);
  // `task` starts whichever agent it is named, a primary one too, and that
  // child keeps only its parent's denies. It names the child by config key,
  // while `GET /agent` reports a display `name` a project can set to anything
  // (Security M2), so no single agent can be singled out: if any agent would
  // skip DorkOS's asks, every task target is refused for this session.
  const requiresHelperRestriction = agents.some(
    (agent) => !holdsDorkosAsks(agent.permission, dataDir, [OPENCODE_SCRATCH])
  );
  if (requiresHelperRestriction || refusedForAgent(current)) {
    // Added even over a turn's own refusal, which the next turn would lift.
    if (!refusedForAgent(current) || !refusesTask(current)) added.push(NO_HELPERS);
    return { added, requiresHelperRestriction, helpersOff: 'agent' };
  }
  if (!turn.helpersAllowed) {
    if (!refusesTask(current)) added.push(SET_BY_TURN, NO_HELPERS);
    return { added, requiresHelperRestriction, helpersOff: 'turn' };
  }
  // Only a session an earlier turn limited needs its agent's own rules again, and again after
  // the person changes them.
  if (current.some((rule) => sameRule(rule, SET_BY_TURN))) {
    const own = taskRules(defaultAgent(agents)?.permission ?? []);
    const now = taskRules(current);
    if (own.length !== now.length || !own.every((rule, i) => sameRule(rule, now[i]!))) {
      added.push(SET_BY_TURN, ...own);
    }
  }
  return { added, requiresHelperRestriction };
}
