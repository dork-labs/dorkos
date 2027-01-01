/**
 * Before each turn, make sure the OpenCode session still carries DorkOS's
 * asks and refuses unsafe subagents (DOR-4394; the rules are in
 * `session-rules.ts`).
 *
 * The SDK's v1 types predate session rules and resolved agent rulesets, so
 * both are read off the wire and checked here. Anything this cannot read or
 * write stops the turn: a turn that might skip DorkOS's asks does not run.
 *
 * @module services/runtimes/opencode/messaging/keep-asks
 */
import { z } from 'zod';
import type { OpencodeClient } from '@opencode-ai/sdk';
import type { MessageOpts } from '@dorkos/shared/agent-runtime';
import { ceilingHoldsForOutsider, ceilingIsByKey } from '@dorkos/shared/permission-semantics';
import { unwrap } from '../sessions/session-mapper.js';
import { resolveOpenCodeDataDir } from '../opencode-data-dir.js';
import {
  HELPERS_OFF_THIS_TURN_NOTE,
  HELPERS_REFUSED_NOTE,
  planSessionRules,
} from './session-rules.js';

const RuleSchema = z.object({
  permission: z.string(),
  pattern: z.string(),
  action: z.enum(['allow', 'ask', 'deny']),
});
const SessionRulesSchema = z.object({ permission: z.array(RuleSchema).optional() });
const AgentsSchema = z.array(
  z.object({
    name: z.string(),
    mode: z.enum(['primary', 'subagent', 'all']),
    // OpenCode answers `null` for an agent whose settings leave it out.
    hidden: z.boolean().nullish(),
    permission: z.array(RuleSchema),
  })
);

/**
 * Whether this turn may start helpers. A turn held for someone DorkOS can't vouch for, one a key
 * below Full autonomy started, and one an outside app started may not.
 */
function mayStartHelpers(opts: MessageOpts | undefined): boolean {
  const ceiling = opts?.permissionCeiling;
  return (
    opts?.wordsFrom !== 'outside' &&
    !ceilingIsByKey(ceiling) &&
    !(ceiling !== undefined && ceilingHoldsForOutsider(ceiling))
  );
}

/**
 * Add whatever DorkOS's asks are missing on one session, and set whether this
 * turn may start helpers, or throw.
 *
 * The model is told on every turn `task` is refused, not only the turn the
 * deny was added (DOR-4447): without that, all it sees is OpenCode's bare
 * refusal.
 *
 * @param client - The sidecar client.
 * @param ocSessionId - The OpenCode session about to take a turn.
 * @param directory - The session's directory, which decides the project's agents.
 * @param opts - The turn's options.
 * @returns The prompt options and whether the current rule decision explains
 *   the helper restriction to the person.
 */
export async function keepDorkosAsks(
  client: OpencodeClient,
  ocSessionId: string,
  directory: string,
  opts?: MessageOpts
): Promise<{ options: MessageOpts | undefined; explainHelpersOff: boolean }> {
  const [session, agents] = await Promise.all([
    client.session.get({ path: { id: ocSessionId } }),
    client.app.agents({ query: { directory } }),
  ]);
  const rules = SessionRulesSchema.parse(unwrap(session, 'session.get')).permission ?? [];
  const resolved = AgentsSchema.parse(unwrap(agents, 'app.agents'));
  const { added, requiresHelperRestriction, helpersOff } = planSessionRules(
    rules,
    resolved,
    resolveOpenCodeDataDir(),
    { helpersAllowed: mayStartHelpers(opts) }
  );
  if (added.length > 0) {
    // The v1 body type has no `permission`; the sidecar takes it (pinned 1.19.3).
    unwrap(
      await client.session.update({
        path: { id: ocSessionId },
        body: { permission: added } as never,
      }),
      'session.update'
    );
  }
  if (!helpersOff) return { options: opts, explainHelpersOff: false };
  const note = helpersOff === 'agent' ? HELPERS_REFUSED_NOTE : HELPERS_OFF_THIS_TURN_NOTE;
  const append = [opts?.systemPromptAppend, note].filter(Boolean).join('\n\n');
  return {
    options: { ...opts, systemPromptAppend: append },
    explainHelpersOff: requiresHelperRestriction,
  };
}
