/**
 * The refusal an agent reads when its config patch names an operator-only
 * setting, and which settings its shell may reset. Split out of
 * `config-write-policy.ts`, which holds the policy table, so that file stays
 * inside its line budget.
 *
 * @module services/core/operator/operator-only-refusal
 */
import { CONFIG_WRITE_POLICY } from './config-write-policy.js';
import { OPERATOR_ONLY_STAKES } from './operator-only-stakes.js';
import { personSettingGuidance } from './person-setting-guidance.js';

/**
 * The clause for a refused path with no stake on file. Deliberately says only
 * what is certainly true, so an unclassified path can never be described as
 * something it is not. The drift guard keeps this out of normal use.
 */
const OPERATOR_ONLY_FALLBACK_DESCRIPTION = 'Settings the person keeps for themselves';

/**
 * The refusal an agent reads. Names exactly what it may not change, says why in
 * one plain sentence, and tells it what to do instead, because this text lands in
 * a model's context and a model that is only told "no" will try again.
 *
 * The "why" is per stake, not one blanket claim: the paths are grouped by
 * {@link OPERATOR_ONLY_STAKES} and each group gets the sentence that is true of
 * it. A refusal that overstates what a setting does is a lie the model then
 * carries into the rest of the conversation (DOR-1044).
 *
 * @param paths - The offending policy paths, from {@link findOperatorOnlyPaths}.
 * @returns One paragraph written for the model.
 */
export function describeOperatorOnlyRefusal(paths: readonly string[]): string {
  const remaining = new Set(paths);
  const clauses: string[] = [];

  for (const group of OPERATOR_ONLY_STAKES) {
    const matched = paths.filter((path) => group.paths.includes(path));
    if (matched.length === 0) continue;
    for (const path of matched) remaining.delete(path);
    clauses.push(`${group.description}: ${matched.join(', ')}.`);
  }

  if (remaining.size > 0) {
    clauses.push(`${OPERATOR_ONLY_FALLBACK_DESCRIPTION}: ${[...remaining].join(', ')}.`);
  }

  return [
    'DorkOS changed nothing.',
    "These settings are the person's to choose, not yours.",
    ...clauses,
    personSettingGuidance(paths, 'Ask the person to change them in DorkOS Settings.'),
    'If your patch also had ordinary settings in it, send those again on their own and they will go through.',
  ].join(' ');
}

/**
 * Whether an agent's shell may reset this key.
 *
 * An agent may reset what it may also write. A default is not always the stricter
 * value, so resetting a person's setting is changing it.
 *
 * Yes only when the key names at least one known setting and every setting at or
 * under it is `agent-writable`. No key means the whole config, which holds a
 * person's settings, so that is a no. So is a key the policy does not list,
 * including an escaped or bracketed spelling of one it does: the store could read
 * such a key as a person's setting.
 *
 * @param key - The dot-path given to the command, or undefined for a full reset.
 * @returns True when nothing under the key is a person's to choose.
 */
export function agentMayResetConfig(key: string | undefined): boolean {
  if (!key) return false;
  const covered = Object.entries(CONFIG_WRITE_POLICY).filter(
    ([path]) => path === key || path.startsWith(`${key}.`) || path.startsWith(`${key}[]`)
  );
  return covered.length > 0 && covered.every(([, access]) => access === 'agent-writable');
}
